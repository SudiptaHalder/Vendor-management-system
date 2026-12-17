import { Router } from 'express';
import { prisma } from '@vendor-management/database';
import { authMiddleware } from '../middleware/auth.middleware';
import { importInvoicesFromSap } from '../services/ediInvoiceService';
import {
  postGateEntryForInvoice,
  postGrnForInvoice,
  getGrnWorklist,
  grnItemSummary,
  syncReversalsFromSap,
  GrnError
} from '../services/grnService';
import { requireRole, GRN_ROLES } from '../middleware/requireRole';

// Admin-only: invoices vendors submitted through Manual EDI.
const router = Router();

// Prisma returns Decimal objects - send plain numbers to the frontend
const toNumber = (value: any) => (value === null || value === undefined ? null : Number(value));

const serializeGrn = (grn: any) => ({
  ...grn,
  lines: grn.lines?.map((line: any) => ({ ...line, quantity: toNumber(line.quantity) }))
});

const serializeInvoice = (invoice: any) => ({
  ...invoice,
  totalAmount: toNumber(invoice.totalAmount),
  lines: invoice.lines?.map((line: any) => ({
    ...line,
    quantity: toNumber(line.quantity),
    unitPrice: toNumber(line.unitPrice),
    lineTotal: toNumber(line.lineTotal)
  })),
  grns: invoice.grns?.map(serializeGrn)
});

// Posted / reversed GRNs only - failed attempts stay on the GRN page
const grnsForDisplay = {
  where: { status: { in: ['posted', 'reversed'] } },
  include: { lines: true },
  orderBy: { postedAt: 'asc' as const }
};

const handleError = (res: any, error: any, fallback: string) => {
  if (error instanceof GrnError) {
    return res.status(error.status).json({ success: false, error: error.message });
  }
  console.error(`${fallback}:`, error);
  res.status(500).json({ success: false, error: error.message || fallback });
};

const userLabel = (req: any) => req.user?.email || req.user?.id || 'admin';

router.get('/', authMiddleware, async (req, res) => {
  try {
    const invoices = await prisma.edi_invoices.findMany({
      orderBy: { submittedAt: 'desc' },
      include: {
        _count: { select: { lines: true } },
        grns: { where: grnsForDisplay.where, select: { status: true, materialDocument: true, materialDocYear: true } }
      }
    });

    res.json({
      success: true,
      data: invoices.map((invoice) => ({
        ...serializeInvoice(invoice),
        lineCount: invoice._count.lines
      })),
      count: invoices.length
    });
  } catch (error: any) {
    console.error('Error fetching EDI invoices:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch invoices' });
  }
});

// Invoice Generated Report: invoices submitted between ?from and ?to
// (ISO timestamps - the browser sends its local day/week/month boundaries),
// with lines and the vendor's contact details. Registered before /:id.
router.get('/report', authMiddleware, async (req, res) => {
  try {
    const from = new Date(String(req.query.from || ''));
    const to = new Date(String(req.query.to || ''));
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || from > to) {
      return res.status(400).json({ success: false, error: 'Valid from and to dates are required' });
    }

    const invoices = await prisma.edi_invoices.findMany({
      where: { submittedAt: { gte: from, lte: to } },
      orderBy: { submittedAt: 'desc' },
      include: { lines: { orderBy: { lineId: 'asc' } }, grns: grnsForDisplay }
    });

    const vendors = await prisma.vendors.findMany({
      where: { supplierCode: { in: Array.from(new Set(invoices.map((i) => i.supplierCode))) } },
      select: { supplierCode: true, supplierName: true, email: true, contactName: true, city: true, gstn: true }
    });
    const vendorByCode = new Map(vendors.map((v) => [v.supplierCode, v]));

    res.json({
      success: true,
      data: invoices.map((invoice) => {
        const vendor = vendorByCode.get(invoice.supplierCode);
        return {
          ...serializeInvoice(invoice),
          supplierName: invoice.supplierName || vendor?.supplierName || null,
          vendorEmail: vendor?.email || null,
          vendorContact: vendor?.contactName || null,
          vendorCity: vendor?.city || null,
          vendorGstin: vendor?.gstn || null
        };
      }),
      count: invoices.length
    });
  } catch (error: any) {
    console.error('Error building invoice report:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to build invoice report' });
  }
});

// Registered before /:id so "import-from-sap" isn't read as an id
router.post('/import-from-sap', authMiddleware, async (req, res) => {
  try {
    const result = await importInvoicesFromSap();
    console.log(`📥 EDI invoice import from SAP: ${result.imported} imported, ${result.skipped} already stored`);
    res.json({ success: true, data: result });
  } catch (error: any) {
    console.error('Error importing EDI invoices from SAP:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to import invoices from SAP' });
  }
});

// Stores GRN page: invoices that went through the gate (103) with how much
// of each item is still waiting for GRN (105). Registered before /:id.
router.get('/grn-worklist', authMiddleware, requireRole(...GRN_ROLES), async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(String(req.query.days || '90'), 10) || 90, 1), 730);
    const rows = await getGrnWorklist(days);
    res.json({
      success: true,
      data: rows.map(({ invoice, items }) => {
        const { lines, ...rest } = serializeInvoice(invoice);
        return { ...rest, items };
      })
    });
  } catch (error: any) {
    handleError(res, error, 'Failed to load GRN worklist');
  }
});

// Check SAP for gate entries / GRNs reversed there (104 / 106). Also runs
// on a timer from index.ts.
router.post('/sync-reversals', authMiddleware, async (_req, res) => {
  try {
    res.json({ success: true, data: await syncReversalsFromSap() });
  } catch (error: any) {
    handleError(res, error, 'Failed to check SAP for reversals');
  }
});

// Gate entry (103) in SAP - done at the gate on Verify Delivery after the
// barcode is scanned. Goods go into GR blocked stock.
router.post('/:id/post-gate-entry', authMiddleware, async (req, res) => {
  try {
    const result = await postGateEntryForInvoice(req.params.id, userLabel(req));
    res.status(result.ok ? 200 : 502).json({
      success: result.ok,
      error: result.ok ? undefined : result.message,
      data: {
        gateEntryStatus: result.invoice.gateEntryStatus,
        gateEntryDocument: result.invoice.gateEntryDocument,
        gateEntryDocYear: result.invoice.gateEntryDocYear,
        gateEntryPostedAt: result.invoice.gateEntryPostedAt,
        gateEntryPostedBy: result.invoice.gateEntryPostedBy,
        gateEntryMessage: result.invoice.gateEntryMessage
      }
    });
  } catch (error: any) {
    handleError(res, error, 'Failed to post gate entry');
  }
});

// GRN (105) in SAP for the quantity stores accepted - moves it from blocked
// to unrestricted stock. Body: { items: [{ poItemNumber, quantity }] }
router.post('/:id/grns', authMiddleware, requireRole(...GRN_ROLES), async (req, res) => {
  try {
    const result = await postGrnForInvoice(req.params.id, req.body?.items, userLabel(req));
    const invoice = await prisma.edi_invoices.findUnique({
      where: { id: req.params.id },
      include: { lines: true, grns: { include: { lines: true } } }
    });
    res.status(result.ok ? 201 : 502).json({
      success: result.ok,
      error: result.ok ? undefined : result.message,
      data: { grn: serializeGrn(result.grn), items: invoice ? grnItemSummary(invoice) : [] }
    });
  } catch (error: any) {
    handleError(res, error, 'Failed to post GRN');
  }
});

router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const invoice = await prisma.edi_invoices.findUnique({
      where: { id: req.params.id },
      include: { lines: { orderBy: { lineId: 'asc' } }, grns: grnsForDisplay }
    });
    if (!invoice) {
      return res.status(404).json({ success: false, error: 'Invoice not found' });
    }
    res.json({ success: true, data: serializeInvoice(invoice) });
  } catch (error: any) {
    console.error('Error fetching EDI invoice:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch invoice' });
  }
});

export default router;
