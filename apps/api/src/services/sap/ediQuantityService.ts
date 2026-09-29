import { SAPAuth } from './shared/sapAuth';
import { ScheduleLineItem } from './schedulingAgreementService';

const INBOUND_DELIVERY_BASE = '/sap/opu/odata/sap/API_INBOUND_DELIVERY_SRV;v=0002';

/**
 * Balance-quantity rules for EDI: a vendor can only invoice up to what's
 * left on each PO line, and every submitted EDI (an SAP Inbound Delivery)
 * immediately reduces that balance - even before goods are received.
 *
 *   remaining = ordered - (quantity on all inbound deliveries for that line)
 */
export interface LineBalance {
  ordered: number;
  invoiced: number;
  remaining: number;
}

// PO items come back as "10" from the PO API but "000010" from the
// delivery API - compare them numerically.
const normalizeItem = (item: string | number) => String(parseInt(String(item), 10));

const toNumber = (v: any) => {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : n;
};

/** Total quantity already on inbound deliveries (EDIs) per PO item. */
export async function getInvoicedQuantityByItem(poNumber: string): Promise<Map<string, number>> {
  const client = SAPAuth.getInstance().getClient();
  const totals = new Map<string, number>();
  const pageSize = 1000;

  for (let skip = 0; ; skip += pageSize) {
    const response = await client.get(`${INBOUND_DELIVERY_BASE}/A_InbDeliveryItem`, {
      params: {
        $format: 'json',
        $filter: `ReferenceSDDocument eq '${poNumber}'`,
        $select: 'ReferenceSDDocumentItem,ActualDeliveryQuantity',
        $top: pageSize,
        $skip: skip
      }
    });
    const page = response.data.d?.results || [];
    for (const item of page) {
      const key = normalizeItem(item.ReferenceSDDocumentItem);
      totals.set(key, (totals.get(key) || 0) + toNumber(item.ActualDeliveryQuantity));
    }
    if (page.length < pageSize) break;
  }

  return totals;
}

/**
 * Same totals as getInvoicedQuantityByItem, but for every PO of a supplier
 * in one pass (poNumber -> item -> quantity) - used to hide POs with no
 * balance left from the EDI dropdown without one SAP call per PO.
 */
export async function getInvoicedQuantitiesForSupplier(supplierCode: string): Promise<Map<string, Map<string, number>>> {
  const client = SAPAuth.getInstance().getClient();
  const byPo = new Map<string, Map<string, number>>();
  const pageSize = 500;

  for (let skip = 0; ; skip += pageSize) {
    const response = await client.get(`${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader`, {
      params: {
        $format: 'json',
        $filter: `Supplier eq '${supplierCode}'`,
        $select: 'DeliveryDocument,to_DeliveryDocumentItem/ReferenceSDDocument,to_DeliveryDocumentItem/ReferenceSDDocumentItem,to_DeliveryDocumentItem/ActualDeliveryQuantity',
        $expand: 'to_DeliveryDocumentItem',
        $top: pageSize,
        $skip: skip
      }
    });
    const headers = response.data.d?.results || [];
    for (const header of headers) {
      for (const item of header.to_DeliveryDocumentItem?.results || []) {
        if (!item.ReferenceSDDocument) continue;
        const perItem = byPo.get(item.ReferenceSDDocument) || new Map<string, number>();
        const key = normalizeItem(item.ReferenceSDDocumentItem);
        perItem.set(key, (perItem.get(key) || 0) + toNumber(item.ActualDeliveryQuantity));
        byPo.set(item.ReferenceSDDocument, perItem);
      }
    }
    if (headers.length < pageSize) break;
  }

  return byPo;
}

/** Regular PO: balance per PurchaseOrderItem (keyed by PurchaseOrderItem). */
export function balancesForPurchaseOrderItems(poItems: any[], invoiced: Map<string, number>): Record<string, LineBalance> {
  const balances: Record<string, LineBalance> = {};
  for (const item of poItems) {
    const ordered = toNumber(item.OrderQuantity);
    const used = invoiced.get(normalizeItem(item.PurchaseOrderItem)) || 0;
    // SAP's own "completely delivered" flag also closes the line (covers
    // goods received without going through an EDI).
    const remaining = item.IsCompletelyDelivered === true ? 0 : Math.max(ordered - used, 0);
    balances[item.PurchaseOrderItem] = { ordered, invoiced: used, remaining };
  }
  return balances;
}

/**
 * Scheduling agreement: deliveries only reference the item, not the
 * schedule line, so the item's invoiced total is allocated to its schedule
 * lines oldest-first. Goods received outside VMS (PrevDelivQtyOfScheduleLine)
 * are respected by taking whichever consumed total is larger per item.
 * Keyed by the "{item}-{scheduleLine}" id the vendor endpoints use.
 */
export function balancesForScheduleLines(lines: ScheduleLineItem[], invoiced: Map<string, number>): Record<string, LineBalance> {
  const balances: Record<string, LineBalance> = {};
  const byItem = new Map<string, ScheduleLineItem[]>();
  for (const line of lines) {
    const key = normalizeItem(line.schedulingAgreementItem);
    byItem.set(key, [...(byItem.get(key) || []), line]);
  }

  byItem.forEach((itemLines, key) => {
    const received = itemLines.reduce((sum, l) => sum + l.receivedQty, 0);
    let toAllocate = Math.max(invoiced.get(key) || 0, received);

    const ordered = [...itemLines].sort(
      (a, b) => (parseInt(a.scheduleLine, 10) || 0) - (parseInt(b.scheduleLine, 10) || 0)
    );
    for (const line of ordered) {
      const used = Math.min(line.quantity, toAllocate);
      toAllocate -= used;
      balances[line.id] = { ordered: line.quantity, invoiced: used, remaining: Math.max(line.quantity - used, 0) };
    }
  });

  return balances;
}

// Two EDIs for the same PO submitted at the same moment could both pass
// the balance check. Serialize check-and-create per PO within this process.
const poLocks = new Map<string, Promise<unknown>>();

export async function withPoLock<T>(poNumber: string, fn: () => Promise<T>): Promise<T> {
  const previous = poLocks.get(poNumber) || Promise.resolve();
  const run = previous.catch(() => undefined).then(fn);
  poLocks.set(poNumber, run);
  try {
    return await run;
  } finally {
    if (poLocks.get(poNumber) === run) poLocks.delete(poNumber);
  }
}
