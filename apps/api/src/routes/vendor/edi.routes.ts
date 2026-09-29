import { Router } from 'express';
import { vendorMiddleware } from '../../middleware/vendor.middleware';
import { authMiddleware } from '../../middleware/auth.middleware';
import { SAPAuth } from '../../services/sap/shared/sapAuth';
import { createInboundDeliveryFromEDI } from '../../services/sap/inboundDeliveryService';
import {
  isSchedulingAgreementNumber,
  getSchedulingAgreementByNumber,
  getSchedulingAgreementsForSupplier
} from '../../services/sap/schedulingAgreementService';
import {
  LineBalance,
  getInvoicedQuantityByItem,
  getInvoicedQuantitiesForSupplier,
  balancesForPurchaseOrderItems,
  balancesForScheduleLines,
  withPoLock
} from '../../services/sap/ediQuantityService';

const router = Router();

// Validation failures the vendor can act on - returned as 400 with the message.
class EdiRequestError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

interface EdiLine {
  id: string; // line id the vendor endpoints use: PO item "10", or SA "10-1"
  poItemNumber: string; // what SAP's Inbound Delivery references (the item)
  materialCode: string;
  uom: string;
  plantCode: string | null;
  balance: LineBalance;
}

const getVendorId = (req: any): string | undefined => req.user?.username || req.vendor?.supplierCode;

// Only digits/letters are ever valid in a PO number - stripping the rest
// keeps quotes etc. out of the OData URL.
const cleanPoNumber = (value: any) => String(value || '').replace(/[^a-zA-Z0-9]/g, '');

/**
 * Loads a PO / scheduling agreement fresh from SAP, checks it belongs to
 * the vendor and is still open, and returns every line with its balance.
 * Never trusts client-supplied material/uom/plant for a write.
 */
async function loadOpenPoLines(poNumber: string, vendorId: string): Promise<{ isSchedulingAgreement: boolean; lines: EdiLine[] }> {
  if (!poNumber) throw new EdiRequestError('Invalid PO number');

  const invoicedPromise = getInvoicedQuantityByItem(poNumber);
  // Fetched in parallel; if we bail out early, don't leave it unhandled.
  invoicedPromise.catch(() => undefined);

  if (isSchedulingAgreementNumber(poNumber)) {
    const sa = await getSchedulingAgreementByNumber(poNumber);
    if (!sa) throw new EdiRequestError('Scheduling agreement not found', 404);
    if (sa.supplier !== vendorId) {
      console.warn(`⚠️ Vendor ${vendorId} tried to access scheduling agreement ${poNumber} belonging to ${sa.supplier}`);
      throw new EdiRequestError('Access denied - This scheduling agreement does not belong to you', 403);
    }
    if (sa.status === 'completed' || sa.status === 'cancelled') {
      throw new EdiRequestError(`Scheduling agreement ${poNumber} is ${sa.status} - no new EDI can be created against it`);
    }

    const balances = balancesForScheduleLines(sa.lineItems, await invoicedPromise);
    return {
      isSchedulingAgreement: true,
      lines: sa.lineItems.map((line) => ({
        id: line.id,
        // SAP's Inbound Delivery only references the item, not the schedule line.
        poItemNumber: line.schedulingAgreementItem,
        materialCode: line.materialCode || '',
        uom: line.uom || '',
        plantCode: sa.plantCode,
        balance: balances[line.id]
      }))
    };
  }

  const client = SAPAuth.getInstance().getClient();
  const poResponse = await client.get(
    `/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder('${poNumber}')`,
    { params: { $format: 'json', $expand: 'to_PurchaseOrderItem' } }
  );

  const po = poResponse.data.d;
  if (!po) throw new EdiRequestError('Purchase order not found', 404);
  if (po.Supplier !== vendorId) {
    console.warn(`⚠️ Vendor ${vendorId} tried to access PO ${poNumber} belonging to ${po.Supplier}`);
    throw new EdiRequestError('Access denied - This PO does not belong to you', 403);
  }

  const sapLineItems = po.to_PurchaseOrderItem?.results || [];

  // Same "completed" rule as the vendor PO list: every item fully
  // delivered, or SAP processing status 05 (Completed).
  const allDelivered = sapLineItems.length > 0 && sapLineItems.every((i: any) => i.IsCompletelyDelivered === true);
  if (allDelivered || po.PurchasingProcessingStatus === '05') {
    throw new EdiRequestError(`PO ${poNumber} is completed - no new EDI can be created against it`);
  }

  const balances = balancesForPurchaseOrderItems(sapLineItems, await invoicedPromise);
  return {
    isSchedulingAgreement: false,
    lines: sapLineItems.map((item: any) => ({
      id: item.PurchaseOrderItem,
      poItemNumber: item.PurchaseOrderItem,
      materialCode: item.Material,
      // The unit field on A_PurchaseOrderItem is PurchaseOrderQuantityUnit -
      // OrderUnit doesn't exist, which is why UOM used to be blank.
      uom: item.PurchaseOrderQuantityUnit || '',
      // Plant only exists on the item, not the PO header.
      plantCode: item.Plant || null,
      balance: balances[item.PurchaseOrderItem]
    }))
  };
}

function sendError(res: any, error: any, context: string) {
  if (error instanceof EdiRequestError) {
    return res.status(error.status).json({ success: false, error: error.message });
  }
  // console.error truncates nested objects by default - stringify fully so
  // SAP's errordetails array (often more specific than the top-level
  // message) actually shows up in the logs.
  console.error(`${context}:`, JSON.stringify(error?.response?.data || { message: error.message }, null, 2));
  return res.status(500).json({
    success: false,
    error: error?.response?.data?.error?.message?.value || error.message || context
  });
}

// Balance per line for the EDI form: how much of each PO line the vendor
// can still invoice (ordered minus every EDI already submitted).
router.get('/remaining/:poNumber', vendorMiddleware, async (req, res) => {
  try {
    const vendorId = getVendorId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, error: 'Not authenticated - No vendor ID' });
    }

    const { lines } = await loadOpenPoLines(cleanPoNumber(req.params.poNumber), vendorId);
    const data: Record<string, LineBalance & { uom: string }> = {};
    lines.forEach((line) => {
      data[line.id] = { ...line.balance, uom: line.uom };
    });

    res.json({ success: true, data });
  } catch (error: any) {
    sendError(res, error, 'Failed to load remaining quantities');
  }
});

// Remaining (still-invoiceable) total per PO for this vendor - lets the EDI
// dropdown hide POs whose every line is already fully invoiced but that SAP
// hasn't marked completed yet (goods not received). One SAP call per data
// set rather than one per PO.
router.get('/balances', vendorMiddleware, async (req, res) => {
  try {
    const vendorId = getVendorId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, error: 'Not authenticated - No vendor ID' });
    }

    const client = SAPAuth.getInstance().getClient();
    const fetchPurchaseOrders = async () => {
      const orders: any[] = [];
      const pageSize = 200;
      for (let skip = 0; ; skip += pageSize) {
        const response = await client.get('/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder', {
          params: {
            $format: 'json',
            $filter: `Supplier eq '${vendorId}'`,
            $select: 'PurchaseOrder,to_PurchaseOrderItem/PurchaseOrderItem,to_PurchaseOrderItem/OrderQuantity,to_PurchaseOrderItem/IsCompletelyDelivered',
            $expand: 'to_PurchaseOrderItem',
            $top: pageSize,
            $skip: skip
          }
        });
        const page = response.data.d?.results || [];
        orders.push(...page);
        if (page.length < pageSize) break;
      }
      return orders;
    };

    const [orders, agreements, invoicedByPo] = await Promise.all([
      fetchPurchaseOrders(),
      getSchedulingAgreementsForSupplier(vendorId).catch((schedError: any) => {
        console.error('⚠️ Could not fetch scheduling agreements for balances:', schedError.message);
        return [];
      }),
      getInvoicedQuantitiesForSupplier(vendorId)
    ]);

    const sumRemaining = (balances: Record<string, LineBalance>) =>
      Object.values(balances).reduce((sum, b) => sum + b.remaining, 0);

    const data: Record<string, number> = {};
    for (const po of orders) {
      const balances = balancesForPurchaseOrderItems(po.to_PurchaseOrderItem?.results || [], invoicedByPo.get(po.PurchaseOrder) || new Map());
      data[po.PurchaseOrder] = sumRemaining(balances);
    }
    for (const sa of agreements) {
      const balances = balancesForScheduleLines(sa.lineItems, invoicedByPo.get(sa.poNumber) || new Map());
      data[sa.poNumber] = sumRemaining(balances);
    }

    res.json({ success: true, data });
  } catch (error: any) {
    sendError(res, error, 'Failed to load PO balances');
  }
});

// Submit a manual EDI as an SAP Inbound Delivery (ASN) against a PO.
// Price/invoice fields entered by the vendor stay local only - this SAP
// API is a logistics document with no price fields (see inboundDeliveryService).
router.post('/submit', vendorMiddleware, async (req, res) => {
  try {
    const vendorId = getVendorId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, error: 'Not authenticated - No vendor ID' });
    }

    const { vehicleNo, invoiceNo, lineItems } = req.body;
    const poNumber = cleanPoNumber(req.body.poNumber);

    if (!poNumber || !Array.isArray(lineItems) || lineItems.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'poNumber and at least one line item are required'
      });
    }

    // Check-balance-then-create must not interleave with another EDI for
    // the same PO, or both could pass the same balance.
    const result = await withPoLock(poNumber, async () => {
      const { lines } = await loadOpenPoLines(poNumber, vendorId);

      // The same line sent twice in one request counts against its balance together.
      const requestedById = new Map<string, number>();
      for (const li of lineItems) {
        const quantity = Number(li.quantity);
        if (!quantity || quantity <= 0) {
          throw new EdiRequestError(`Invalid quantity for line ${li.poItemNumber}`);
        }
        const id = String(li.poItemNumber);
        requestedById.set(id, (requestedById.get(id) || 0) + quantity);
      }

      const resolvedLineItems = Array.from(requestedById.entries()).map(([id, quantity]) => {
        const line = lines.find((l) => l.id === id);
        if (!line) {
          throw new EdiRequestError(`Line ${id} not found on PO ${poNumber}`);
        }
        if (quantity > line.balance.remaining) {
          throw new EdiRequestError(
            `Line ${id}: you can invoice at most ${line.balance.remaining} ${line.uom} ` +
            `(ordered ${line.balance.ordered}, already invoiced ${line.balance.invoiced}) - you entered ${quantity}`
          );
        }
        return {
          poItemNumber: line.poItemNumber,
          materialCode: line.materialCode,
          uom: line.uom,
          quantity,
          plantCode: line.plantCode
        };
      });

      return createInboundDeliveryFromEDI({
        supplierCode: vendorId,
        poNumber,
        vehicleNo,
        supplierReference: invoiceNo,
        lineItems: resolvedLineItems
      });
    });

    console.log(`✅ Created SAP Inbound Delivery ${result.deliveryDocument} for vendor ${vendorId}, PO ${poNumber}`);

    res.json({
      success: true,
      data: {
        deliveryDocument: result.deliveryDocument
      }
    });
  } catch (error: any) {
    sendError(res, error, 'Failed to submit EDI to SAP');
  }
});

// Gate-verification lookup: scan the barcode (SAP DeliveryDocument number),
// fetch the delivery LIVE from SAP (never from our own DB) so a vendor can't
// forge what the gateman sees - the only way to fake this is to fake SAP itself.
router.get('/verify/:deliveryDocument', authMiddleware, async (req, res) => {
  try {
    // Strip anything that isn't alphanumeric before it goes anywhere near
    // the SAP URL - a stray quote/space (mistyped, or copy-pasted from
    // somewhere that quoted the value) breaks OData's string literal syntax
    // and SAP rejects it with a generic "Malformed URI literal syntax".
    const deliveryDocument = req.params.deliveryDocument.replace(/[^a-zA-Z0-9]/g, '');

    if (!deliveryDocument) {
      return res.status(400).json({ success: false, error: 'Invalid delivery document number scanned' });
    }

    const sapAuth = SAPAuth.getInstance();
    const client = sapAuth.getClient();

    const response = await client.get(
      `/sap/opu/odata/sap/API_INBOUND_DELIVERY_SRV;v=0002/A_InbDeliveryHeader('${deliveryDocument}')`,
      { params: { $format: 'json', $expand: 'to_DeliveryDocumentItem' } }
    );

    const header = response.data.d;
    if (!header) {
      return res.status(404).json({ success: false, error: 'No delivery found for this barcode' });
    }

    const items = header.to_DeliveryDocumentItem?.results || [];

    // header.OrderID is not populated by SAP for deliveries created with a
    // ReferenceSDDocument - the real PO number only lives on each item.
    const poNumber = items[0]?.ReferenceSDDocument || null;

    res.json({
      success: true,
      data: {
        deliveryDocument: header.DeliveryDocument,
        supplier: header.Supplier,
        vehicleNo: header.BillOfLading || null,
        supplierReference: header.DeliveryDocumentBySupplier || null,
        deliveryDate: header.DeliveryDate,
        poNumber,
        lineItems: items.map((item: any) => ({
          poItemNumber: item.ReferenceSDDocumentItem,
          materialCode: item.Material,
          materialDesc: item.DeliveryDocumentItemText || null,
          quantity: item.ActualDeliveryQuantity,
          uom: item.DeliveryQuantityUnit
        }))
      }
    });
  } catch (error: any) {
    if (error?.response?.status === 404) {
      return res.status(404).json({ success: false, error: 'No delivery found for this barcode' });
    }
    console.error(
      'Error verifying delivery:',
      JSON.stringify(error?.response?.data || { message: error.message }, null, 2)
    );
    res.status(500).json({
      success: false,
      error: error?.response?.data?.error?.message?.value || error.message || 'Failed to verify delivery'
    });
  }
});

export default router;
