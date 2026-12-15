-- CreateTable
CREATE TABLE "edi_invoices" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "invoiceNumber" TEXT NOT NULL,
    "invoiceDate" DATE,
    "supplierCode" TEXT NOT NULL,
    "supplierName" TEXT,
    "poNumber" TEXT NOT NULL,
    "isSchedulingAgreement" BOOLEAN NOT NULL DEFAULT false,
    "deliveryDocument" TEXT NOT NULL,
    "vehicleNo" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "totalAmount" DECIMAL(19,2),
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "source" TEXT NOT NULL DEFAULT 'vms',
    "submittedAt" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edi_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edi_invoice_lines" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "invoiceId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "poItemNumber" TEXT NOT NULL,
    "materialCode" TEXT,
    "materialDesc" TEXT,
    "uom" TEXT,
    "quantity" DECIMAL(19,3) NOT NULL,
    "unitPrice" DECIMAL(19,4),
    "lineTotal" DECIMAL(19,2),

    CONSTRAINT "edi_invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "edi_invoices_deliveryDocument_key" ON "edi_invoices"("deliveryDocument");

-- CreateIndex
CREATE INDEX "idx_edi_invoices_supplier_invoice" ON "edi_invoices"("supplierCode", "invoiceNumber");

-- CreateIndex
CREATE INDEX "idx_edi_invoices_ponumber" ON "edi_invoices"("poNumber");

-- CreateIndex
CREATE INDEX "idx_edi_invoices_submittedat" ON "edi_invoices"("submittedAt");

-- CreateIndex
CREATE INDEX "idx_edi_invoice_lines_invoiceid" ON "edi_invoice_lines"("invoiceId");

-- AddForeignKey
ALTER TABLE "edi_invoice_lines" ADD CONSTRAINT "fk_edi_invoice_lines_invoice" FOREIGN KEY ("invoiceId") REFERENCES "edi_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

