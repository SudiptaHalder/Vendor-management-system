import { SAPAuth } from './shared/sapAuth';

// SAP_COM_0106 - Inbound Delivery / ASN integration
const INBOUND_DELIVERY_BASE = '/sap/opu/odata/sap/API_INBOUND_DELIVERY_SRV;v=0002';

export interface CreateAsnLineItem {
  poItemNumber: string; // SAP PurchaseOrderItem, e.g. '10'
  materialCode: string;
  uom: string;
  quantity: number;
  plantCode?: string | null;
}

export interface CreateAsnParams {
  supplierCode: string;
  poNumber: string;
  vehicleNo?: string;
  supplierReference?: string; // vendor's own document number (e.g. their invoice/challan no.)
  lineItems: CreateAsnLineItem[];
}

export interface CreateAsnResult {
  deliveryDocument: string;
  raw: any;
  // PO items whose delivery/put-away quantity confirmation failed. The
  // delivery itself exists in SAP; these need confirming there.
  unconfirmedItems: string[];
}

/**
 * Creates an Inbound Delivery (ASN) in SAP with reference to a Purchase Order.
 *
 * Deliberately does NOT send price/amount fields - this API is a logistics
 * document (quantities only). Pricing already lives on the PO in SAP; if the
 * vendor's entered price/total needs to reach SAP too, that's a separate
 * Supplier Invoice API integration, not this one.
 */
export async function createInboundDeliveryFromEDI(params: CreateAsnParams): Promise<CreateAsnResult> {
  const { supplierCode, poNumber, vehicleNo, supplierReference, lineItems } = params;

  if (!lineItems || lineItems.length === 0) {
    throw new Error('At least one line item is required');
  }

  const payload: Record<string, any> = {
    Supplier: supplierCode,
    to_DeliveryDocumentItem: {
      results: lineItems.map((item) => ({
        ReferenceSDDocument: poNumber,
        ReferenceSDDocumentItem: item.poItemNumber,
        Material: item.materialCode,
        ActualDeliveryQuantity: String(item.quantity),
        DeliveryQuantityUnit: item.uom,
        ...(item.plantCode ? { Plant: item.plantCode } : {})
      }))
    }
  };

  // BillOfLading is the closest field SAP's create schema actually accepts
  // for a transport reference - MeansOfTransport exists on read but is not
  // settable at creation. Confirm with the SAP team if a dedicated field
  // for vehicle number exists elsewhere.
  if (vehicleNo) {
    payload.BillOfLading = vehicleNo;
  }

  // "External delivery/ASN number as known by the supplier" - the closest
  // fit for the vendor's own reference number.
  if (supplierReference) {
    payload.DeliveryDocumentBySupplier = supplierReference;
  }

  const sapAuth = SAPAuth.getInstance();
  // No $format on writes - SAP OData rejects system query options on POST;
  // JSON is already negotiated via the Accept header on the shared client.
  const response = await sapAuth.postWithCsrf<any>(
    `${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader`,
    payload
  );

  const deliveryDocument = response?.d?.DeliveryDocument;
  if (!deliveryDocument) {
    throw new Error('SAP did not return a DeliveryDocument number for the created ASN');
  }

  const unconfirmedItems = await confirmDeliveryQuantities(deliveryDocument, lineItems, response?.d?.to_DeliveryDocumentItem?.results);
  return { deliveryDocument, raw: response, unconfirmedItems };
}

/**
 * Sets the delivery and put-away quantity on each item of a delivery to the
 * quantity the vendor entered. Returns the PO items that couldn't be
 * confirmed. Never throws - the delivery already exists at this point.
 */
export async function confirmDeliveryQuantities(
  deliveryDocument: string,
  lineItems: CreateAsnLineItem[],
  createdItemsFromCreate?: any[]
): Promise<string[]> {
  const sapAuth = SAPAuth.getInstance();

  // Creating the delivery only sets ActualDeliveryQuantity. SAP treats
  // "Delivery Quantity" and "Put Away Quantity" as separate mandatory fields
  // that stay unset until explicitly confirmed - this action sets both to
  // the same value the vendor entered, in the item's sales unit (uom).
  // Several requested lines can share a PO item (e.g. two schedule lines of
  // the same scheduling agreement item). Matching on the item number alone
  // used to hit the first created line every time - confirming it twice and
  // never confirming the others. Each created line is claimed once, in order.
  const claimed = new Set<any>();
  const samePoItem = (a: string, b: string) => parseInt(a, 10) === parseInt(b, 10);
  const unconfirmedItems: string[] = [];

  let createdItems: any[] = createdItemsFromCreate || [];
  if (createdItems.length === 0) {
    // SAP's create reply doesn't always carry the items (seen on delivery
    // 180000018, Dec 2026) - without them nothing was confirmed. Read them.
    try {
      const itemsResponse = await sapAuth.getClient().get(
        `${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader('${deliveryDocument}')/to_DeliveryDocumentItem`,
        { params: { $format: 'json' } }
      );
      createdItems = itemsResponse.data.d?.results || [];
    } catch (error: any) {
      console.error(`❌ Could not read the items of delivery ${deliveryDocument} to confirm quantities:`, error.message);
      return lineItems.map((item) => item.poItemNumber);
    }
  }

  const confirmItem = async (createdItem: any, requested: CreateAsnLineItem, freshEtag: boolean) => {
    // This action requires an If-Match header with the item's current ETag
    // (SAP returns 428 Precondition Required without it). The create
    // response normally already carries it; fall back to a fresh GET if not
    // (and on retry, since a failed attempt may have changed it).
    let etag = freshEtag ? undefined : createdItem.__metadata?.etag;
    if (!etag) {
      const client = sapAuth.getClient();
      const itemResponse = await client.get(
        `${INBOUND_DELIVERY_BASE}/A_InbDeliveryItem(DeliveryDocument='${deliveryDocument}',DeliveryDocumentItem='${createdItem.DeliveryDocumentItem}')`
      );
      etag = itemResponse.headers['etag'];
    }

    await sapAuth.postWithCsrf<any>(
      `${INBOUND_DELIVERY_BASE}/PutawayOneItemWithSalesQuantity`,
      undefined,
      {
        headers: etag ? { 'If-Match': etag } : {},
        params: {
          ActualDeliveryQuantity: `${requested.quantity}M`,
          DeliveryDocument: `'${deliveryDocument}'`,
          DeliveryDocumentItem: `'${createdItem.DeliveryDocumentItem}'`,
          DeliveryQuantityUnit: `'${requested.uom}'`
        }
      },
      `${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader`
    );
  };

  for (const requested of lineItems) {
    const createdItem = createdItems.find(
      (i: any) => !claimed.has(i) && samePoItem(i.ReferenceSDDocumentItem, requested.poItemNumber)
    );
    if (createdItem) claimed.add(createdItem);
    if (!createdItem) {
      console.warn(`⚠️ Could not match created delivery item for PO item ${requested.poItemNumber} - skipping putaway/delivery quantity confirmation`);
      unconfirmedItems.push(requested.poItemNumber);
      continue;
    }

    // The delivery already exists in SAP at this point. A failure here used
    // to throw, so the vendor saw an error, resubmitted and SAP got a second
    // delivery for the same invoice. Retry once, then report it instead.
    try {
      await confirmItem(createdItem, requested, false);
    } catch (firstError: any) {
      console.warn(`⚠️ Quantity confirmation failed for delivery ${deliveryDocument} item ${createdItem.DeliveryDocumentItem}, retrying:`, firstError.message);
      try {
        await confirmItem(createdItem, requested, true);
      } catch (secondError: any) {
        console.error(`❌ Quantity confirmation failed twice for delivery ${deliveryDocument} item ${createdItem.DeliveryDocumentItem} (PO item ${requested.poItemNumber}) - confirm it in SAP:`, secondError.message);
        unconfirmedItems.push(requested.poItemNumber);
      }
    }
  }

  return unconfirmedItems;
}

export interface DeliveryRecord {
  deliveryDocument: string;
  vehicleNo: string | null;
  supplierReference: string | null;
  deliveryDate: string | null;
  items: Array<{
    poItemNumber: string;
    materialCode: string;
    quantity: string;
    uom: string;
  }>;
}

/**
 * Finds every Inbound Delivery (ASN) created against a given PO or
 * scheduling agreement number, for showing delivery history in a PO's
 * detail view. ReferenceSDDocument only lives on the item entity, so this
 * queries items first, then looks up each unique header found.
 */
export async function getDeliveriesForReferenceDocument(referenceDocument: string): Promise<DeliveryRecord[]> {
  const sapAuth = SAPAuth.getInstance();
  const client = sapAuth.getClient();

  const itemsResponse = await client.get(`${INBOUND_DELIVERY_BASE}/A_InbDeliveryItem`, {
    params: {
      $format: 'json',
      $filter: `ReferenceSDDocument eq '${referenceDocument}'`
    }
  });

  const items = itemsResponse.data.d?.results || [];
  if (items.length === 0) {
    return [];
  }

  const deliveryDocumentNumbers: string[] = Array.from(new Set(items.map((i: any) => i.DeliveryDocument as string)));

  const headers = await Promise.all(
    deliveryDocumentNumbers.map((docNumber: string) =>
      client
        .get(`${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader('${docNumber}')`, { params: { $format: 'json' } })
        .then((r: any) => r.data.d)
        .catch(() => null)
    )
  );

  const headerByDocNumber = new Map<string, any>();
  headers.forEach((h: any) => {
    if (h) headerByDocNumber.set(h.DeliveryDocument, h);
  });

  return deliveryDocumentNumbers.map((docNumber) => {
    const header = headerByDocNumber.get(docNumber);
    const docItems = items.filter((i: any) => i.DeliveryDocument === docNumber);

    return {
      deliveryDocument: docNumber,
      vehicleNo: header?.BillOfLading || null,
      supplierReference: header?.DeliveryDocumentBySupplier || null,
      deliveryDate: header?.DeliveryDate || null,
      items: docItems.map((i: any) => ({
        poItemNumber: i.ReferenceSDDocumentItem,
        materialCode: i.Material,
        quantity: i.ActualDeliveryQuantity,
        uom: i.DeliveryQuantityUnit
      }))
    };
  });
}
