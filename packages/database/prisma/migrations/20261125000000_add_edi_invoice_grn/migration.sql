-- AlterTable
ALTER TABLE "edi_invoices" ADD COLUMN     "grnMaterialDocYear" TEXT,
ADD COLUMN     "grnMaterialDocument" TEXT,
ADD COLUMN     "grnMessage" TEXT,
ADD COLUMN     "grnPostedAt" TIMESTAMP(6),
ADD COLUMN     "grnPostedBy" TEXT,
ADD COLUMN     "grnStatus" TEXT;

