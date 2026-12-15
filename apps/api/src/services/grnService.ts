import axios from 'axios';
import { prisma } from '@vendor-management/database';
import { SAPAuth } from './sap/shared/sapAuth';
import { isSchedulingAgreementNumber, getSchedulingAgreementAsPurchaseOrder } from './sap/schedulingAgreementService';

/**
 * Posts a goods receipt (GRN) in SAP for an EDI invoice through the custom
 * service zhttp_material_grn (built by the SAP team, user ZAPI_USER).
 *
 * Payload agreed with the SAP team:
 *   { invoiceNumber, invoiceDate: "yyyy-MM-dd", vehicleNo,
 *     items: [{ purchaseOrder, purchaseOrderItem, quantity, plant, storageLocation }] }
 * The service rejects a duplicate invoice number per supplier and fiscal
 * year itself; VMS also refuses to post the same invoice twice.
 */

export class GrnError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// One post per invoice at a time - stops a double-click posting twice
const postingInvoices = new Set<string>();

interface PoItemInfo {
  plant: string | null;
  storageLocation: string | null;
}

// Plant and storage location for each PO item, read live from SAP
async function getPoItemInfo(poNumber: string): Promise<Map<string, PoItemInfo>> {
  const byItem = new Map<string, PoItemInfo>();
  const key = (item: string) => String(parseInt(item, 10));

  if (isSchedulingAgreementNumber(poNumber)) {
    const sa = await getSchedulingAgreementAsPurchaseOrder(poNumber);
    for (const item of sa?.to_PurchaseOrderItem.results || []) {
      byItem.set(key(item.PurchaseOrderItem), { plant: item.Plant || null, storageLocation: item.StorageLocation || null });
    }
    return byItem;
  }

  const response = await SAPAuth.getInstance().getClient().get(
    `/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder('${poNumber.replace(/[^a-zA-Z0-9]/g, '')}')/to_PurchaseOrderItem`,
    { params: { $format: 'json', $select: 'PurchaseOrderItem,Plant,StorageLocation' } }
  );
  for (const item of response.data.d?.results || []) {
    byItem.set(key(item.PurchaseOrderItem), { plant: item.Plant || null, storageLocation: item.StorageLocation || null });
  }
  return byItem;
}

// yyyy-MM-dd in India time (the invoice's own date, else the day it was submitted)
const toSapDate = (value: Date) =>
  new Date(value.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);

// SAP replies { success, message, matDoc, matDocYear }; the name search below
// is a fallback in case the service's field names change.
function extractMaterialDocument(body: any): { number: string | null; year: string | null } {
  if (body?.matDoc) return { number: String(body.matDoc), year: body.matDocYear ? String(body.matDocYear) : null };
  let number: string | null = null;
  let year: string | null = null;
  const visit = (value: any) => {
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      if (v && typeof v === 'object') {
        visit(v);
      } else if (v !== null && v !== undefined && v !== '') {
        const name = k.toLowerCase();
        if (!year && /year/.test(name) && /(material|matdoc|doc|mblnr|mjahr|grn)/.test(name)) year = String(v);
        else if (!year && name === 'mjahr') year = String(v);
        else if (!number && !/year/.test(name) && /(materialdocument|matdoc|mblnr|grnnumber|grn_no|grnno)/.test(name)) number = String(v);
      }
    }
  };
  visit(body);
  return { number, year };
}

const isSuccess = (body: any) => body && (body.success === true || body.success === 'X' || body.Success === 'X' || body.Success === true);

const messageOf = (body: any): string | null => {
  if (!body) return null;
  if (typeof body === 'string') return body.slice(0, 500);
  return body.message || body.Message || body.error?.message?.value || body.error?.message || null;
};

export async function postGrnForInvoice(invoiceId: string, postedBy: string) {
  if (!process.env.GRN_API_URL || !process.env.GRN_API_USERNAME || !process.env.GRN_API_PASSWORD) {
    throw new GrnError('GRN API is not configured on the server (GRN_API_URL / GRN_API_USERNAME / GRN_API_PASSWORD)', 500);
  }
  if (postingInvoices.has(invoiceId)) {
    throw new GrnError('GRN for this invoice is already being posted - please wait', 409);
  }
  postingInvoices.add(invoiceId);

  try {
    const invoice = await prisma.edi_invoices.findUnique({
      where: { id: invoiceId },
      include: { lines: { orderBy: { lineId: 'asc' } } }
    });
    if (!invoice) throw new GrnError('Invoice not found', 404);
    if (invoice.grnStatus === 'posted') {
      throw new GrnError(`GRN already posted for this invoice: ${invoice.grnMaterialDocument || ''} ${invoice.grnMaterialDocYear || ''}`.trim(), 409);
    }
    if (invoice.lines.length === 0) throw new GrnError('Invoice has no line items to receive');

    const poItems = await getPoItemInfo(invoice.poNumber);

    // Several invoice lines can be the same PO item (e.g. two schedule lines
    // of one scheduling agreement item) - receive them as one quantity.
    const byItem = new Map<string, { quantity: number; plant: string | null }>();
    for (const line of invoice.lines) {
      const item = String(parseInt(line.poItemNumber, 10));
      const current = byItem.get(item) || { quantity: 0, plant: line.plantCode };
      current.quantity += Number(line.quantity);
      byItem.set(item, current);
    }

    const items = Array.from(byItem.entries()).map(([item, { quantity, plant }]) => {
      const sap = poItems.get(item);
      const itemPlant = plant || sap?.plant;
      if (!itemPlant) throw new GrnError(`No plant found for PO ${invoice.poNumber} item ${item}`);
      return {
        purchaseOrder: invoice.poNumber,
        purchaseOrderItem: item,
        quantity: quantity.toFixed(3),
        plant: itemPlant,
        storageLocation: sap?.storageLocation || ''
      };
    });

    const payload = {
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: toSapDate(invoice.invoiceDate || invoice.submittedAt),
      vehicleNo: invoice.vehicleNo || '',
      items
    };

    console.log(`📦 Posting GRN for invoice ${invoice.invoiceNumber} (PO ${invoice.poNumber}):`, JSON.stringify(payload));

    let status = 0;
    let body: any = null;
    try {
      const response = await axios.post(process.env.GRN_API_URL, payload, {
        auth: { username: process.env.GRN_API_USERNAME, password: process.env.GRN_API_PASSWORD },
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        timeout: 60000,
        validateStatus: () => true
      });
      status = response.status;
      body = response.data;
    } catch (networkError: any) {
      body = { message: `Could not reach SAP: ${networkError.message}` };
    }

    console.log(`📦 GRN API replied HTTP ${status}:`, typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body));

    const ok = status >= 200 && status < 300 && isSuccess(body);
    const { number, year } = ok ? extractMaterialDocument(body) : { number: null, year: null };

    let message = messageOf(body);
    if (status === 401) message = 'SAP rejected the GRN API login (ZAPI_USER) - ask the SAP team to check the user/password for this system';
    else if (!ok && typeof body === 'string' && /<html/i.test(body)) message = `SAP returned HTTP ${status}`;
    else if (!ok && !message) message = `GRN posting failed (HTTP ${status || 'no response'})`;

    const updated = await prisma.edi_invoices.update({
      where: { id: invoice.id },
      data: ok
        ? {
            grnStatus: 'posted',
            grnMaterialDocument: number,
            grnMaterialDocYear: year,
            grnPostedAt: new Date(),
            grnPostedBy: postedBy,
            grnMessage: message || (number ? null : 'Posted - SAP reply had no material document number, see server log')
          }
        : {
            grnStatus: 'failed',
            grnMaterialDocument: null,
            grnMaterialDocYear: null,
            grnMessage: message,
            grnPostedBy: postedBy,
            grnPostedAt: new Date()
          }
    });

    return { ok, httpStatus: status, message, invoice: updated };
  } finally {
    postingInvoices.delete(invoiceId);
  }
}

/** GRN details for the invoice behind a delivery (barcode), for the gate page. */
export async function getInvoiceGrnByDelivery(deliveryDocument: string) {
  return prisma.edi_invoices.findUnique({
    where: { deliveryDocument },
    select: {
      id: true,
      invoiceNumber: true,
      grnStatus: true,
      grnMaterialDocument: true,
      grnMaterialDocYear: true,
      grnPostedAt: true,
      grnPostedBy: true,
      grnMessage: true
    }
  });
}
