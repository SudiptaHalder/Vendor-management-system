import axios from 'axios';
import { prisma } from '@vendor-management/database';
import { SAPAuth } from './sap/shared/sapAuth';
import { isSchedulingAgreementNumber, getSchedulingAgreementAsPurchaseOrder } from './sap/schedulingAgreementService';

/**
 * Goods movements for EDI invoices through the custom SAP service
 * zhttp_material_grn (built by the SAP team, user ZAPI_USER):
 *
 *   103 Gate Entry - gate scans the barcode on Verify Delivery; goods go into
 *                    GR blocked stock. Quantity is the invoice quantity.
 *   105 GRN        - stores accept the checked quantity; goods move from
 *                    blocked to unrestricted stock. Can be done in parts.
 *   104 / 106      - reversals of the above. Done in SAP only; VMS reads them
 *                    back (syncReversalsFromSap) and marks the entry reversed.
 *
 * 103 payload agreed with the SAP team:
 *   { invoiceNumber, invoiceDate: "yyyy-MM-dd", vehicleNo,
 *     items: [{ purchaseOrder, purchaseOrderItem, quantity, plant, storageLocation }] }
 * Reply: { success, message, matDoc, matDocYear }
 */

export class GrnError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// One posting per invoice at a time - stops a double-click posting twice
const postingInvoices = new Set<string>();

const withInvoiceLock = async <T>(invoiceId: string, work: () => Promise<T>): Promise<T> => {
  if (postingInvoices.has(invoiceId)) {
    throw new GrnError('This invoice is already being posted - please wait', 409);
  }
  postingInvoices.add(invoiceId);
  try {
    return await work();
  } finally {
    postingInvoices.delete(invoiceId);
  }
};

const itemKey = (item: string) => String(parseInt(item, 10));

interface PoItemInfo {
  plant: string | null;
  storageLocation: string | null;
}

// Plant and storage location for each PO item, read live from SAP
async function getPoItemInfo(poNumber: string): Promise<Map<string, PoItemInfo>> {
  const byItem = new Map<string, PoItemInfo>();

  if (isSchedulingAgreementNumber(poNumber)) {
    const sa = await getSchedulingAgreementAsPurchaseOrder(poNumber);
    for (const item of sa?.to_PurchaseOrderItem.results || []) {
      byItem.set(itemKey(item.PurchaseOrderItem), { plant: item.Plant || null, storageLocation: item.StorageLocation || null });
    }
    return byItem;
  }

  const response = await SAPAuth.getInstance().getClient().get(
    `/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder('${poNumber.replace(/[^a-zA-Z0-9]/g, '')}')/to_PurchaseOrderItem`,
    { params: { $format: 'json', $select: 'PurchaseOrderItem,Plant,StorageLocation' } }
  );
  for (const item of response.data.d?.results || []) {
    byItem.set(itemKey(item.PurchaseOrderItem), { plant: item.Plant || null, storageLocation: item.StorageLocation || null });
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

const assertApiConfigured = () => {
  if (!process.env.GRN_API_URL || !process.env.GRN_API_USERNAME || !process.env.GRN_API_PASSWORD) {
    throw new GrnError('GRN API is not configured on the server (GRN_API_URL / GRN_API_USERNAME / GRN_API_PASSWORD)', 500);
  }
};

// One call to zhttp_material_grn; never throws for SAP-side failures
async function callMaterialGrnApi(label: string, payload: any) {
  console.log(`📦 ${label}:`, JSON.stringify(payload));

  let status = 0;
  let body: any = null;
  try {
    const response = await axios.post(process.env.GRN_API_URL as string, payload, {
      auth: { username: process.env.GRN_API_USERNAME as string, password: process.env.GRN_API_PASSWORD as string },
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: 60000,
      validateStatus: () => true
    });
    status = response.status;
    body = response.data;
  } catch (networkError: any) {
    body = { message: `Could not reach SAP: ${networkError.message}` };
  }

  console.log(`📦 SAP replied HTTP ${status}:`, typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body));

  const ok = status >= 200 && status < 300 && isSuccess(body);
  const { number, year } = ok ? extractMaterialDocument(body) : { number: null, year: null };

  let message = messageOf(body);
  if (status === 401) message = 'SAP rejected the GRN API login (ZAPI_USER) - ask the SAP team to check the user/password for this system';
  else if (!ok && typeof body === 'string' && /<html/i.test(body)) message = `SAP returned HTTP ${status}`;
  else if (!ok && !message) message = `Posting failed (HTTP ${status || 'no response'})`;

  return { ok, status, message, number, year };
}

// Invoice quantity per PO item (several invoice lines can be the same PO
// item, e.g. two schedule lines of one scheduling agreement item)
const quantityByItem = (lines: Array<{ poItemNumber: string; quantity: any; plantCode: string | null }>) => {
  const byItem = new Map<string, { quantity: number; plant: string | null }>();
  for (const line of lines) {
    const item = itemKey(line.poItemNumber);
    const current = byItem.get(item) || { quantity: 0, plant: line.plantCode };
    current.quantity += Number(line.quantity);
    byItem.set(item, current);
  }
  return byItem;
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/* ------------------------------------------------------------------ */
/* 103 Gate Entry                                                      */
/* ------------------------------------------------------------------ */

export async function postGateEntryForInvoice(invoiceId: string, postedBy: string) {
  assertApiConfigured();

  return withInvoiceLock(invoiceId, async () => {
    const invoice = await prisma.edi_invoices.findUnique({
      where: { id: invoiceId },
      include: { lines: { orderBy: { lineId: 'asc' } } }
    });
    if (!invoice) throw new GrnError('Invoice not found', 404);
    if (invoice.gateEntryStatus === 'posted') {
      throw new GrnError(`Gate entry already posted for this invoice: ${invoice.gateEntryDocument || ''} ${invoice.gateEntryDocYear || ''}`.trim(), 409);
    }
    if (invoice.lines.length === 0) throw new GrnError('Invoice has no line items to receive');

    const poItems = await getPoItemInfo(invoice.poNumber);

    const items = Array.from(quantityByItem(invoice.lines).entries()).map(([item, { quantity, plant }]) => {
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

    const result = await callMaterialGrnApi(`Posting gate entry (103) for invoice ${invoice.invoiceNumber} (PO ${invoice.poNumber})`, {
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: toSapDate(invoice.invoiceDate || invoice.submittedAt),
      vehicleNo: invoice.vehicleNo || '',
      items
    });

    const updated = await prisma.edi_invoices.update({
      where: { id: invoice.id },
      data: {
        gateEntryStatus: result.ok ? 'posted' : 'failed',
        gateEntryDocument: result.number,
        gateEntryDocYear: result.year,
        gateEntryPostedAt: new Date(),
        gateEntryPostedBy: postedBy,
        gateEntryMessage: result.ok
          ? result.message || (result.number ? null : 'Posted - SAP reply had no material document number, see server log')
          : result.message,
        gateEntryReversalDoc: null,
        gateEntryReversedAt: null
      }
    });

    return { ok: result.ok, httpStatus: result.status, message: result.message, invoice: updated };
  });
}

/* ------------------------------------------------------------------ */
/* 105 GRN                                                             */
/* ------------------------------------------------------------------ */

type InvoiceWithGrns = NonNullable<Awaited<ReturnType<typeof loadInvoiceForGrn>>>;

const loadInvoiceForGrn = (invoiceId: string) =>
  prisma.edi_invoices.findUnique({
    where: { id: invoiceId },
    include: {
      lines: { orderBy: { lineId: 'asc' } },
      grns: { include: { lines: true }, orderBy: { postedAt: 'asc' } }
    }
  });

/**
 * Per PO item: quantity that went through the gate (103), quantity already
 * accepted by stores (posted 105s, reversed ones don't count) and what's
 * left to accept.
 */
export function grnItemSummary(invoice: Pick<InvoiceWithGrns, 'lines' | 'grns'>) {
  const accepted = new Map<string, number>();
  for (const grn of invoice.grns) {
    if (grn.status !== 'posted') continue;
    for (const line of grn.lines) {
      const item = itemKey(line.poItemNumber);
      accepted.set(item, (accepted.get(item) || 0) + Number(line.quantity));
    }
  }

  return Array.from(quantityByItem(invoice.lines).entries()).map(([item, { quantity, plant }]) => {
    const first = invoice.lines.find((line) => itemKey(line.poItemNumber) === item);
    const acceptedQty = round3(accepted.get(item) || 0);
    return {
      poItemNumber: item,
      materialCode: first?.materialCode || null,
      materialDesc: first?.materialDesc || null,
      uom: first?.uom || null,
      plant,
      gateEntryQuantity: round3(quantity),
      acceptedQuantity: acceptedQty,
      remainingQuantity: round3(Math.max(0, quantity - acceptedQty))
    };
  });
}

export async function postGrnForInvoice(
  invoiceId: string,
  requested: Array<{ poItemNumber: string; quantity: number }>,
  postedBy: string
) {
  assertApiConfigured();

  return withInvoiceLock(invoiceId, async () => {
    const invoice = await loadInvoiceForGrn(invoiceId);
    if (!invoice) throw new GrnError('Invoice not found', 404);
    if (invoice.gateEntryStatus !== 'posted' || !invoice.gateEntryDocument) {
      throw new GrnError(
        invoice.gateEntryStatus === 'reversed'
          ? 'The gate entry for this invoice was reversed in SAP - GRN cannot be posted'
          : 'Gate entry has not been posted for this invoice yet'
      );
    }

    const summary = new Map(grnItemSummary(invoice).map((row) => [row.poItemNumber, row]));
    const quantities = new Map<string, number>();
    for (const entry of requested || []) {
      const item = itemKey(String(entry.poItemNumber));
      const quantity = round3(Number(entry.quantity));
      if (!Number.isFinite(quantity) || quantity < 0) throw new GrnError(`Invalid quantity for item ${item}`);
      if (quantity === 0) continue;
      const row = summary.get(item);
      if (!row) throw new GrnError(`Item ${item} is not on this invoice`);
      const total = round3((quantities.get(item) || 0) + quantity);
      if (total > row.remainingQuantity) {
        throw new GrnError(
          `Item ${item}: ${total} is more than the ${row.remainingQuantity} ${row.uom || ''} still waiting for GRN (gate entry ${row.gateEntryQuantity}, already accepted ${row.acceptedQuantity})`.replace(/\s+/g, ' ')
        );
      }
      quantities.set(item, total);
    }
    if (quantities.size === 0) throw new GrnError('Enter the accepted quantity for at least one item');

    // The SAP team has not yet shared the 105 request format or given
    // ZAPI_USER access to 105. Until GRN_105_ENABLED=true, everything above
    // is checked but nothing is sent to SAP.
    if (process.env.GRN_105_ENABLED !== 'true') {
      throw new GrnError('GRN posting to SAP is not switched on yet - waiting for the SAP team to enable movement type 105', 503);
    }

    const poItems = await getPoItemInfo(invoice.poNumber);
    const items = Array.from(quantities.entries()).map(([item, quantity]) => {
      const sap = poItems.get(item);
      return {
        purchaseOrder: invoice.poNumber,
        purchaseOrderItem: item,
        quantity: quantity.toFixed(3),
        plant: summary.get(item)?.plant || sap?.plant || '',
        storageLocation: sap?.storageLocation || ''
      };
    });

    // PROVISIONAL - confirm field names with the SAP team before switching on
    const result = await callMaterialGrnApi(`Posting GRN (105) for invoice ${invoice.invoiceNumber} (PO ${invoice.poNumber})`, {
      movementType: '105',
      referenceDocument: invoice.gateEntryDocument,
      referenceDocumentYear: invoice.gateEntryDocYear,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: toSapDate(invoice.invoiceDate || invoice.submittedAt),
      vehicleNo: invoice.vehicleNo || '',
      items
    });

    const grn = await prisma.edi_invoice_grns.create({
      data: {
        invoiceId: invoice.id,
        status: result.ok ? 'posted' : 'failed',
        materialDocument: result.number,
        materialDocYear: result.year,
        message: result.ok
          ? result.message || (result.number ? null : 'Posted - SAP reply had no material document number, see server log')
          : result.message,
        postedBy,
        lines: {
          create: Array.from(quantities.entries()).map(([poItemNumber, quantity]) => ({ poItemNumber, quantity }))
        }
      },
      include: { lines: true }
    });

    return { ok: result.ok, httpStatus: result.status, message: result.message, grn };
  });
}

/** Gate-entered invoices with their GRN progress, for the stores GRN page. */
export async function getGrnWorklist(days: number) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const invoices = await prisma.edi_invoices.findMany({
    where: { gateEntryStatus: { in: ['posted', 'reversed'] }, gateEntryPostedAt: { gte: since } },
    orderBy: { gateEntryPostedAt: 'desc' },
    include: {
      lines: { orderBy: { lineId: 'asc' } },
      grns: { include: { lines: true }, orderBy: { postedAt: 'asc' } }
    }
  });
  return invoices.map((invoice) => ({ invoice, items: grnItemSummary(invoice) }));
}

/** Gate entry and GRN details for the invoice behind a delivery (barcode). */
export async function getInvoiceGrnByDelivery(deliveryDocument: string) {
  return prisma.edi_invoices.findUnique({
    where: { deliveryDocument },
    select: {
      id: true,
      invoiceNumber: true,
      gateEntryStatus: true,
      gateEntryDocument: true,
      gateEntryDocYear: true,
      gateEntryPostedAt: true,
      gateEntryPostedBy: true,
      gateEntryMessage: true,
      gateEntryReversalDoc: true,
      gateEntryReversedAt: true,
      grns: {
        where: { status: { in: ['posted', 'reversed'] } },
        select: { materialDocument: true, materialDocYear: true, status: true, postedAt: true },
        orderBy: { postedAt: 'asc' }
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Reversals (104 / 106) done in SAP                                   */
/* ------------------------------------------------------------------ */

const MATERIAL_DOCUMENT_API = '/sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV';
let syncRunning = false;

/**
 * Finds gate entries and GRNs that were cancelled in SAP: a reversal
 * document (104 for a 103, 106 for a 105) carries the original document in
 * ReversedMaterialDocument. Looks at documents posted in the last year.
 */
export async function syncReversalsFromSap() {
  if (syncRunning) return { checked: 0, reversed: 0, skipped: true };
  syncRunning = true;
  try {
    const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const [gateEntries, grns] = await Promise.all([
      prisma.edi_invoices.findMany({
        where: { gateEntryStatus: 'posted', gateEntryDocument: { not: null }, gateEntryPostedAt: { gte: since } },
        select: { id: true, gateEntryDocument: true, gateEntryDocYear: true }
      }),
      prisma.edi_invoice_grns.findMany({
        where: { status: 'posted', materialDocument: { not: null }, postedAt: { gte: since } },
        select: { id: true, materialDocument: true, materialDocYear: true }
      })
    ]);

    type Doc = { kind: 'gate' | 'grn'; id: string; number: string; year: string };
    const docs: Doc[] = [
      ...gateEntries.map((g) => ({ kind: 'gate' as const, id: g.id, number: g.gateEntryDocument as string, year: g.gateEntryDocYear || '' })),
      ...grns.map((g) => ({ kind: 'grn' as const, id: g.id, number: g.materialDocument as string, year: g.materialDocYear || '' }))
    ].filter((d) => /^\d+$/.test(d.number) && /^\d{4}$/.test(d.year));

    const client = SAPAuth.getInstance().getClient();
    let reversed = 0;

    for (let i = 0; i < docs.length; i += 15) {
      const chunk = docs.slice(i, i + 15);
      const filter = chunk
        .map((d) => `(ReversedMaterialDocument eq '${d.number}' and ReversedMaterialDocumentYear eq '${d.year}')`)
        .join(' or ');
      const response = await client.get(`${MATERIAL_DOCUMENT_API}/A_MaterialDocumentItem`, {
        params: { $format: 'json', $filter: filter, $select: 'MaterialDocument,MaterialDocumentYear,ReversedMaterialDocument,ReversedMaterialDocumentYear,GoodsMovementType' }
      });

      for (const item of response.data.d?.results || []) {
        const doc = chunk.find((d) => d.number === item.ReversedMaterialDocument && d.year === item.ReversedMaterialDocumentYear);
        if (!doc) continue;
        const reversalDoc = `${item.MaterialDocument}/${item.MaterialDocumentYear}`;
        const updated =
          doc.kind === 'gate'
            ? await prisma.edi_invoices.updateMany({
                where: { id: doc.id, gateEntryStatus: 'posted' },
                data: { gateEntryStatus: 'reversed', gateEntryReversalDoc: reversalDoc, gateEntryReversedAt: new Date() }
              })
            : await prisma.edi_invoice_grns.updateMany({
                where: { id: doc.id, status: 'posted' },
                data: { status: 'reversed', reversalDocument: reversalDoc, reversedAt: new Date() }
              });
        if (updated.count > 0) {
          reversed++;
          console.log(`↩️  ${doc.kind === 'gate' ? 'Gate entry' : 'GRN'} ${doc.number}/${doc.year} was reversed in SAP by ${reversalDoc} (${item.GoodsMovementType})`);
        }
      }
    }

    return { checked: docs.length, reversed, skipped: false };
  } finally {
    syncRunning = false;
  }
}
