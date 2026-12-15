import { Router } from 'express';
import { prisma } from '@vendor-management/database';
import { authMiddleware } from '../middleware/auth.middleware';
import { importInvoicesFromSap } from '../services/ediInvoiceService';
import { postGrnForInvoice, GrnError } from '../services/grnService';

// Admin-only: invoices vendors submitted through Manual EDI.
const router = Router();

// Prisma returns Decimal objects - send plain numbers to the frontend
const toNumber = (value: any) => (value === null || value === undefined ? null : Number(value));

const serializeInvoice = (invoice: any) => ({
  ...invoice,
  totalAmount: toNumber(invoice.totalAmount),
  lines: invoice.lines?.map((line: any) => ({
    ...line,
    quantity: toNumber(line.quantity),
    unitPrice: toNumber(line.unitPrice),
    lineTotal: toNumber(line.lineTotal)
  }))
});

router.get('/', authMiddleware, async (req, res) => {
  try {
    const invoices = await prisma.edi_invoices.findMany({
      orderBy: { submittedAt: 'desc' },
      include: { _count: { select: { lines: true } } }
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
      include: { lines: { orderBy: { lineId: 'asc' } } }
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

// Post the goods receipt (GRN) in SAP for this invoice - done by admin at
// the gate after the delivery is verified.
router.post('/:id/post-grn', authMiddleware, async (req, res) => {
  try {
    const postedBy = (req as any).user?.email || (req as any).user?.id || 'admin';
    const result = await postGrnForInvoice(req.params.id, postedBy);
    res.status(result.ok ? 200 : 502).json({
      success: result.ok,
      error: result.ok ? undefined : result.message,
      data: {
        grnStatus: result.invoice.grnStatus,
        grnMaterialDocument: result.invoice.grnMaterialDocument,
        grnMaterialDocYear: result.invoice.grnMaterialDocYear,
        grnPostedAt: result.invoice.grnPostedAt,
        grnPostedBy: result.invoice.grnPostedBy,
        grnMessage: result.invoice.grnMessage
      }
    });
  } catch (error: any) {
    if (error instanceof GrnError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error('Error posting GRN:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to post GRN' });
  }
});

router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const invoice = await prisma.edi_invoices.findUnique({
      where: { id: req.params.id },
      include: { lines: { orderBy: { lineId: 'asc' } } }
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
