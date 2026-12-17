import { prisma } from '@vendor-management/database';
import { SAPAuth } from './sap/shared/sapAuth';
import { isSchedulingAgreementNumber } from './sap/schedulingAgreementService';

const INBOUND_DELIVERY_BASE = '/sap/opu/odata/sap/API_INBOUND_DELIVERY_SRV;v=0002';

export interface EdiInvoiceLineInput {
  lineId: string;
  poItemNumber: string;
  materialCode: string | null;
  materialDesc: string | null;
  uom: string | null;
  plantCode: string | null;
  quantity: number;
  unitPrice: number | null;
  lineTotal: number | null;
}

export interface EdiInvoiceInput {
  invoiceNumber: string;
  invoiceDate: string | null; // YYYY-MM-DD
  supplierCode: string;
  supplierName: string | null;
  poNumber: string;
  deliveryDocument: string;
  vehicleNo: string | null;
  currency?: string;
  lines: EdiInvoiceLineInput[];
}

export const normalizeInvoiceNumber = (value: string) => value.trim().toUpperCase();

// The Supabase pool times out now and then - retry a write a few times
// before giving up, since the SAP side of the submit has already happened.
async function withDbRetry<T>(work: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error: any) {
      // A unique-constraint error won't go away by retrying
      if (attempt >= attempts || error?.code === 'P2002') throw error;
      console.warn(`⚠️ Database write failed (attempt ${attempt}/${attempts}), retrying:`, error.message);
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

/** An invoice number can only be used once per vendor (case-insensitive). */
export async function findDuplicateInvoice(supplierCode: string, invoiceNumber: string) {
  return prisma.edi_invoices.findFirst({
    where: {
      supplierCode,
      invoiceNumber: { equals: normalizeInvoiceNumber(invoiceNumber), mode: 'insensitive' }
    },
    select: { id: true, deliveryDocument: true, poNumber: true, submittedAt: true }
  });
}

export async function saveSubmittedInvoice(input: EdiInvoiceInput & { status?: string }) {
  const totalAmount = input.lines.reduce((sum, l) => sum + (l.lineTotal ?? 0), 0);

  return withDbRetry(() => prisma.edi_invoices.create({
    data: {
      ...(input.status ? { status: input.status } : {}),
      invoiceNumber: normalizeInvoiceNumber(input.invoiceNumber),
      invoiceDate: input.invoiceDate ? new Date(`${input.invoiceDate}T00:00:00Z`) : null,
      supplierCode: input.supplierCode,
      supplierName: input.supplierName,
      poNumber: input.poNumber,
      isSchedulingAgreement: isSchedulingAgreementNumber(input.poNumber),
      deliveryDocument: input.deliveryDocument,
      vehicleNo: input.vehicleNo,
      currency: input.currency || 'INR',
      totalAmount,
      source: 'vms',
      lines: {
        create: input.lines.map((l) => ({
          lineId: l.lineId,
          poItemNumber: l.poItemNumber,
          materialCode: l.materialCode,
          materialDesc: l.materialDesc,
          uom: l.uom,
          plantCode: l.plantCode,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: l.lineTotal
        }))
      }
    }
  }));
}

/**
 * The SAP Inbound Delivery already created for this vendor's invoice number,
 * if any (the invoice number goes to SAP as DeliveryDocumentBySupplier).
 * SAP matches it case-sensitively, so look for the number as typed and in
 * capitals (what VMS sends now). Read-only.
 */
export async function findSapDeliveryForInvoice(supplierCode: string, invoiceNumber: string) {
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
  const variants = Array.from(new Set([invoiceNumber.trim(), normalizeInvoiceNumber(invoiceNumber)]));
  const response = await SAPAuth.getInstance().getClient().get(`${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader`, {
    params: {
      $format: 'json',
      $filter: `Supplier eq ${quote(supplierCode)} and (${variants.map((v) => `DeliveryDocumentBySupplier eq ${quote(v)}`).join(' or ')})`,
      $expand: 'to_DeliveryDocumentItem',
      $orderby: 'DeliveryDocument asc'
    }
  });
  const headers: any[] = response.data.d?.results || [];
  if (headers.length > 1) {
    console.warn(`⚠️ SAP has ${headers.length} deliveries for vendor ${supplierCode} invoice ${invoiceNumber}: ${headers.map((h) => h.DeliveryDocument).join(', ')}`);
  }
  return headers[0] || null;
}

export const sapDeliveryPoNumber = (header: any) =>
  (header.to_DeliveryDocumentItem?.results || []).find((i: any) => i.ReferenceSDDocument)?.ReferenceSDDocument || '';

/** Lines of an invoice as SAP has them on the delivery. */
const sapDeliveryLines = (header: any, unitPriceByItem?: Map<string, number>) =>
  (header.to_DeliveryDocumentItem?.results || []).map((i: any) => {
    const poItemNumber = String(parseInt(i.ReferenceSDDocumentItem, 10) || '');
    const quantity = parseFloat(i.ActualDeliveryQuantity) || 0;
    const unitPrice = unitPriceByItem?.get(poItemNumber) ?? null;
    return {
      lineId: String(parseInt(i.ReferenceSDDocumentItem, 10) || i.DeliveryDocumentItem),
      poItemNumber,
      materialCode: i.Material || null,
      materialDesc: i.DeliveryDocumentItemText || null,
      uom: i.DeliveryQuantityUnit || null,
      plantCode: i.Plant || null,
      quantity,
      unitPrice,
      lineTotal: unitPrice === null ? null : Math.round(quantity * unitPrice * 100) / 100
    };
  });

/**
 * Stores the invoice record for a delivery that exists in SAP but not in
 * VMS - an earlier submit created it in SAP and then failed. Quantities come
 * from SAP; the invoice date and prices from the vendor's resubmission.
 */
export async function saveInvoiceFromSapDelivery(
  header: any,
  details: { invoiceNumber: string; invoiceDate: string | null; supplierName: string | null; unitPriceByItem: Map<string, number> }
) {
  return saveSubmittedInvoice({
    invoiceNumber: details.invoiceNumber,
    invoiceDate: details.invoiceDate,
    supplierCode: header.Supplier,
    supplierName: details.supplierName,
    poNumber: sapDeliveryPoNumber(header),
    deliveryDocument: header.DeliveryDocument,
    vehicleNo: header.BillOfLading || null,
    lines: sapDeliveryLines(header, details.unitPriceByItem)
  });
}

// SAP's supplier name, looked up in batches of 40 codes per call
async function getSupplierNames(codes: string[]): Promise<Map<string, string>> {
  const client = SAPAuth.getInstance().getClient();
  const names = new Map<string, string>();
  const unique = Array.from(new Set(codes.filter(Boolean)));

  for (let i = 0; i < unique.length; i += 40) {
    const batch = unique.slice(i, i + 40);
    try {
      const response = await client.get('/sap/opu/odata/sap/API_BUSINESS_PARTNER/A_Supplier', {
        params: {
          $format: 'json',
          $select: 'Supplier,SupplierName',
          $filter: batch.map((c) => `Supplier eq '${c.replace(/[^a-zA-Z0-9]/g, '')}'`).join(' or '),
          $top: batch.length
        }
      });
      for (const s of response.data.d?.results || []) names.set(s.Supplier, s.SupplierName || '');
    } catch (error: any) {
      console.error('⚠️ Could not fetch supplier names for EDI import:', error.message);
    }
  }
  return names;
}

/**
 * Brings in EDIs that exist in SAP (as Inbound Deliveries) but have no
 * invoice record here - deliveries submitted before invoices were stored,
 * or any whose save failed after SAP accepted them. SAP holds no invoice
 * date or prices, so those stay empty and the record is marked sap_import.
 * Safe to run repeatedly: deliveries already stored are skipped.
 */
export async function importInvoicesFromSap(): Promise<{ imported: number; skipped: number }> {
  const client = SAPAuth.getInstance().getClient();
  const headers: any[] = [];
  const pageSize = 500;

  for (let skip = 0; ; skip += pageSize) {
    const response = await client.get(`${INBOUND_DELIVERY_BASE}/A_InbDeliveryHeader`, {
      params: { $format: 'json', $expand: 'to_DeliveryDocumentItem', $top: pageSize, $skip: skip }
    });
    const page = response.data.d?.results || [];
    headers.push(...page);
    if (page.length < pageSize) break;
  }

  const existing = new Set(
    (await prisma.edi_invoices.findMany({ select: { deliveryDocument: true } })).map((i) => i.deliveryDocument)
  );
  const missing = headers.filter((h) => !existing.has(h.DeliveryDocument));
  const supplierNames = await getSupplierNames(missing.map((h) => h.Supplier));

  // CreationDate is a UTC midnight timestamp and CreationTime a separate
  // "PT04H51M09S" duration, both in UTC (checked against a delivery VMS
  // created at 10:21 IST: SAP says 04:51:09) - combine them.
  const parseSapDateTime = (date: string | null | undefined, time: string | null | undefined) => {
    const match = date ? /\/Date\((-?\d+)/.exec(date) : null;
    if (!match) return null;
    const t = time ? /PT(\d+)H(\d+)M(\d+)S/.exec(time) : null;
    const offsetMs = t ? ((+t[1] * 60 + +t[2]) * 60 + +t[3]) * 1000 : 0;
    return new Date(parseInt(match[1], 10) + offsetMs);
  };

  let imported = 0;
  for (const header of missing) {
    const poNumber = sapDeliveryPoNumber(header);

    await prisma.edi_invoices.create({
      data: {
        // The vendor's invoice number was sent to SAP as the supplier reference
        invoiceNumber: normalizeInvoiceNumber(header.DeliveryDocumentBySupplier || header.DeliveryDocument),
        invoiceDate: null,
        supplierCode: header.Supplier || '',
        supplierName: supplierNames.get(header.Supplier) || null,
        poNumber,
        isSchedulingAgreement: isSchedulingAgreementNumber(poNumber),
        deliveryDocument: header.DeliveryDocument,
        vehicleNo: header.BillOfLading || null,
        totalAmount: null,
        source: 'sap_import',
        submittedAt: parseSapDateTime(header.CreationDate, header.CreationTime) || new Date(),
        lines: { create: sapDeliveryLines(header) }
      }
    });
    imported++;
  }

  // Earlier imports used the date only (showing 5:30 am IST) - correct the
  // time on any imported invoice from SAP's creation date + time.
  const importedInvoices = await prisma.edi_invoices.findMany({
    where: { source: 'sap_import' },
    select: { id: true, deliveryDocument: true, submittedAt: true }
  });
  for (const inv of importedInvoices) {
    const header = headers.find((h) => h.DeliveryDocument === inv.deliveryDocument);
    const actual = header ? parseSapDateTime(header.CreationDate, header.CreationTime) : null;
    if (actual && actual.getTime() !== inv.submittedAt.getTime()) {
      await prisma.edi_invoices.update({ where: { id: inv.id }, data: { submittedAt: actual } });
    }
  }

  // Plant was added to invoice lines later - fill it in from SAP for any
  // stored invoice that doesn't have it yet (lines match items in order).
  const headerByDelivery = new Map(headers.map((h) => [h.DeliveryDocument, h]));
  const linesMissingPlant = await prisma.edi_invoice_lines.findMany({
    where: { plantCode: null },
    select: { id: true, poItemNumber: true, invoice: { select: { deliveryDocument: true } } },
    orderBy: { id: 'asc' }
  });
  const usedItems = new Set<any>();
  for (const line of linesMissingPlant) {
    const items = headerByDelivery.get(line.invoice.deliveryDocument)?.to_DeliveryDocumentItem?.results || [];
    const item = items.find((i: any) => !usedItems.has(i) && parseInt(i.ReferenceSDDocumentItem, 10) === parseInt(line.poItemNumber, 10));
    if (!item?.Plant) continue;
    usedItems.add(item);
    await prisma.edi_invoice_lines.update({ where: { id: line.id }, data: { plantCode: item.Plant } });
  }

  return { imported, skipped: headers.length - imported };
}
