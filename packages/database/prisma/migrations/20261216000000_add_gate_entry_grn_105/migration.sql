-- AlterTable
ALTER TABLE "edi_invoices" ADD COLUMN     "gateEntryReversalDoc" TEXT,
ADD COLUMN     "gateEntryReversedAt" TIMESTAMP(6);

-- CreateTable
CREATE TABLE "edi_invoice_grns" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "invoiceId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "materialDocument" TEXT,
    "materialDocYear" TEXT,
    "message" TEXT,
    "postedBy" TEXT NOT NULL,
    "postedAt" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversalDocument" TEXT,
    "reversedAt" TIMESTAMP(6),

    CONSTRAINT "edi_invoice_grns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edi_invoice_grn_lines" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "grnId" TEXT NOT NULL,
    "poItemNumber" TEXT NOT NULL,
    "quantity" DECIMAL(19,3) NOT NULL,

    CONSTRAINT "edi_invoice_grn_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_edi_invoice_grns_invoiceid" ON "edi_invoice_grns"("invoiceId");

-- CreateIndex
CREATE INDEX "idx_edi_invoice_grn_lines_grnid" ON "edi_invoice_grn_lines"("grnId");

-- AddForeignKey
ALTER TABLE "edi_invoice_grns" ADD CONSTRAINT "fk_edi_invoice_grns_invoice" FOREIGN KEY ("invoiceId") REFERENCES "edi_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_invoice_grn_lines" ADD CONSTRAINT "fk_edi_invoice_grn_lines_grn" FOREIGN KEY ("grnId") REFERENCES "edi_invoice_grns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

