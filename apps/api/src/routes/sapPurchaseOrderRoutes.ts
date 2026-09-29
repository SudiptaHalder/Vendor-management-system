import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import { SAPAuth } from '../services/sap/sapAuth';
import { purchaseOrderTotal } from '../services/sap/poAmounts';
import {
  isSchedulingAgreementNumber,
  getAllSchedulingAgreementsAsPurchaseOrders,
  getSchedulingAgreementAsPurchaseOrder
} from '../services/sap/schedulingAgreementService';

const router = Router();

// PO/SA headers only carry the supplier code - the name comes from the
// Business Partner API. Names rarely change, so cache them per process.
const supplierNameCache = new Map<string, string>();

async function getSupplierName(supplierCode: string): Promise<string> {
  if (!supplierCode) return '';
  const cached = supplierNameCache.get(supplierCode);
  if (cached !== undefined) return cached;

  try {
    const client = SAPAuth.getInstance().getClient();
    const response = await client.get(
      `/sap/opu/odata/sap/API_BUSINESS_PARTNER/A_Supplier('${supplierCode}')`,
      { params: { $format: 'json', $select: 'SupplierName' } }
    );
    const name = response.data.d?.SupplierName || '';
    supplierNameCache.set(supplierCode, name);
    return name;
  } catch (error: any) {
    console.error(`⚠️ Could not fetch supplier name for ${supplierCode}:`, error.message);
    return '';
  }
}

// Bulk version for the PO list: looks up every uncached supplier in
// batches (one SAP call per ~40 suppliers instead of one per PO).
async function getSupplierNames(supplierCodes: string[]): Promise<Map<string, string>> {
  const missing = Array.from(new Set(supplierCodes.filter((c) => c && !supplierNameCache.has(c))));
  const client = SAPAuth.getInstance().getClient();
  const batchSize = 40;

  const batches: string[][] = [];
  for (let i = 0; i < missing.length; i += batchSize) batches.push(missing.slice(i, i + batchSize));

  await Promise.all(batches.map(async (batch) => {
    try {
      const response = await client.get('/sap/opu/odata/sap/API_BUSINESS_PARTNER/A_Supplier', {
        params: {
          $format: 'json',
          $select: 'Supplier,SupplierName',
          $filter: batch.map((code) => `Supplier eq '${code.replace(/[^a-zA-Z0-9]/g, '')}'`).join(' or '),
          $top: batch.length
        }
      });
      for (const s of response.data.d?.results || []) {
        supplierNameCache.set(s.Supplier, s.SupplierName || '');
      }
    } catch (error: any) {
      console.error('⚠️ Could not fetch a batch of supplier names:', error.message);
    }
  }));

  const names = new Map<string, string>();
  supplierCodes.forEach((code) => names.set(code, supplierNameCache.get(code) || ''));
  return names;
}

// Get purchase orders directly from SAP
router.get('/', authMiddleware, async (req, res) => {
  try {
    // No limit by default - admin needs every PO. `limit` still caps it if passed.
    const { limit, search = '' } = req.query;
    const max = limit ? Number(limit) : Infinity;
    const pageSize = 200;
    const sapAuth = SAPAuth.getInstance();
    const client = sapAuth.getClient();

    let baseUrl = `/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder?$expand=to_PurchaseOrderItem&$orderby=PurchaseOrderDate desc&$format=json`;

    if (search) {
      baseUrl += `&$filter=contains(PurchaseOrder, '${search}') or contains(Supplier, '${search}')`;
    }

    // SAP caps a single response, so page through with $skip.
    const orders: any[] = [];
    while (orders.length < max) {
      const url = `${baseUrl}&$top=${Math.min(pageSize, max - orders.length)}&$skip=${orders.length}`;
      console.log(`📡 Fetching purchase orders from SAP: ${url}`);
      const response = await client.get(url);
      const page = response.data.d?.results || [];
      orders.push(...page);
      if (page.length < pageSize) break;
    }

    console.log(`📊 Found ${orders.length} purchase orders`);

    const transformedOrders = orders.map((order: any) => ({
      PurchaseOrder: order.PurchaseOrder,
      PurchaseOrderType: order.PurchaseOrderType,
      Plant: order.to_PurchaseOrderItem?.results?.[0]?.Plant || '',
      Supplier: order.Supplier,
      SupplierName: '', // filled in below - PO headers don't carry it
      PurchaseOrderDate: order.PurchaseOrderDate,
      TotalAmount: purchaseOrderTotal(order.to_PurchaseOrderItem?.results || []),
      DocumentCurrency: order.DocumentCurrency || 'INR',
      PurchasingProcessingStatus: order.PurchasingProcessingStatus,
      to_PurchaseOrderItem: order.to_PurchaseOrderItem || { results: [] }
    }));

    // Scheduling agreements (55-series "open POs") live in a separate SAP
    // API - merge them in so admin sees the same orders vendors do.
    let schedulingAgreements: any[] = [];
    try {
      schedulingAgreements = await getAllSchedulingAgreementsAsPurchaseOrders(max);
      if (search) {
        const term = String(search).toLowerCase();
        schedulingAgreements = schedulingAgreements.filter((sa) =>
          sa.PurchaseOrder?.toLowerCase().includes(term) || sa.Supplier?.toLowerCase().includes(term)
        );
      }
      console.log(`📊 Found ${schedulingAgreements.length} scheduling agreements`);
    } catch (schedError: any) {
      console.error('⚠️ Could not fetch scheduling agreements (continuing with POs only):', schedError.message);
    }

    const combinedOrders = [...transformedOrders, ...schedulingAgreements];

    const supplierNames = await getSupplierNames(combinedOrders.map((o) => o.Supplier));
    combinedOrders.forEach((o) => {
      o.SupplierName = supplierNames.get(o.Supplier) || '';
    });

    res.json({
      success: true,
      data: combinedOrders,
      source: 'SAP Live',
      count: combinedOrders.length
    });
  } catch (error: any) {
    console.error('Error fetching purchase orders from SAP:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch purchase orders from SAP'
    });
  }
});

// Get single purchase order by ID
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    if (isSchedulingAgreementNumber(id)) {
      const sa = await getSchedulingAgreementAsPurchaseOrder(id);
      if (!sa) {
        return res.status(404).json({
          success: false,
          error: 'Scheduling agreement not found'
        });
      }
      sa.SupplierName = await getSupplierName(sa.Supplier);
      return res.json({ success: true, data: sa, source: 'SAP Live' });
    }

    const sapAuth = SAPAuth.getInstance();
    const client = sapAuth.getClient();

    const response = await client.get(
      `/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder('${id}')?$expand=to_PurchaseOrderItem&$format=json`
    );

    const order = response.data.d;

    if (!order) {
      return res.status(404).json({
        success: false,
        error: 'Purchase order not found'
      });
    }

    // Delivery address lives on the items, not the header - show the first
    // item that has one.
    const items = order.to_PurchaseOrderItem?.results || [];
    const addrItem = items.find((i: any) => i.DeliveryAddressName || i.DeliveryAddressCityName);

    res.json({
      success: true,
      data: {
        ...order,
        TotalAmount: purchaseOrderTotal(items),
        SupplierName: await getSupplierName(order.Supplier),
        DeliveryAddress: addrItem
          ? [addrItem.DeliveryAddressFullName || addrItem.DeliveryAddressName,
             [addrItem.DeliveryAddressStreetName, addrItem.DeliveryAddressHouseNumber].filter(Boolean).join(' ')]
              .filter(Boolean).join(', ')
          : undefined,
        DeliveryCity: addrItem
          ? [addrItem.DeliveryAddressCityName, addrItem.DeliveryAddressPostalCode, addrItem.DeliveryAddressRegion].filter(Boolean).join(', ')
          : undefined,
        DeliveryCountry: addrItem?.DeliveryAddressCountry || undefined
      },
      source: 'SAP Live'
    });
  } catch (error: any) {
    console.error('Error fetching purchase order:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch purchase order'
    });
  }
});

export default router;
