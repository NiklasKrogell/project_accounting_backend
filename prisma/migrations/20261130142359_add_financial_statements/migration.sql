-- CreateEnum
CREATE TYPE "CompanyLegalForm" AS ENUM ('OY', 'OSK', 'TMI', 'KY', 'AY', 'OTHER');

-- CreateEnum
CREATE TYPE "FinancialStatementStatus" AS ENUM ('DRAFT', 'FINAL');

-- CreateEnum
CREATE TYPE "CompanySizeClass" AS ENUM ('MICRO', 'SMALL');

-- CreateEnum
CREATE TYPE "SignatoryRole" AS ENUM ('BOARD_CHAIR', 'BOARD_MEMBER', 'DEPUTY_MEMBER', 'CEO');

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "domicile" TEXT,
ADD COLUMN     "legalForm" "CompanyLegalForm";

-- CreateTable
CREATE TABLE "FinancialStatement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "status" "FinancialStatementStatus" NOT NULL DEFAULT 'DRAFT',
    "sizeClass" "CompanySizeClass" NOT NULL DEFAULT 'MICRO',
    "abridgedBalanceSheet" BOOLEAN NOT NULL DEFAULT false,
    "grossResult" BOOLEAN NOT NULL DEFAULT false,
    "firstFiscalYear" BOOLEAN NOT NULL DEFAULT false,
    "notes" JSONB NOT NULL DEFAULT '{}',
    "signingPlace" TEXT,
    "signingDate" DATE,
    "audited" BOOLEAN NOT NULL DEFAULT false,
    "auditorNote" TEXT,
    "auditorReport" TEXT,
    "document" JSONB,
    "documentVersion" INTEGER,
    "finalizedAt" TIMESTAMP(3),
    "finalizedById" TEXT,
    "confirmedOn" DATE,
    "profitDecision" TEXT,
    "pdfFileId" TEXT,
    "ixbrlFileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialStatementSignatory" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "role" "SignatoryRole" NOT NULL,

    CONSTRAINT "FinancialStatementSignatory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatement_fiscalYearId_key" ON "FinancialStatement"("fiscalYearId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatement_pdfFileId_key" ON "FinancialStatement"("pdfFileId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatement_ixbrlFileId_key" ON "FinancialStatement"("ixbrlFileId");

-- CreateIndex
CREATE INDEX "FinancialStatement_companyId_idx" ON "FinancialStatement"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatementSignatory_statementId_position_key" ON "FinancialStatementSignatory"("statementId", "position");

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_fiscalYearId_fkey" FOREIGN KEY ("fiscalYearId") REFERENCES "FiscalYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_pdfFileId_fkey" FOREIGN KEY ("pdfFileId") REFERENCES "StoredFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_ixbrlFileId_fkey" FOREIGN KEY ("ixbrlFileId") REFERENCES "StoredFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatementSignatory" ADD CONSTRAINT "FinancialStatementSignatory_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "FinancialStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A final statement has its frozen document and its PDF. A draft has neither,
-- nor anything that only comes after finalizing (the confirmation and the
-- digital statement). finalizedById may be null on a final one: SetNull.
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_final_state" CHECK (
  (
    "status" = 'FINAL'
    AND "document" IS NOT NULL
    AND "documentVersion" IS NOT NULL
    AND "finalizedAt" IS NOT NULL
    AND "pdfFileId" IS NOT NULL
  )
  OR (
    "status" = 'DRAFT'
    AND "document" IS NULL
    AND "documentVersion" IS NULL
    AND "finalizedAt" IS NULL
    AND "finalizedById" IS NULL
    AND "pdfFileId" IS NULL
    AND "confirmedOn" IS NULL
    AND "profitDecision" IS NULL
    AND "ixbrlFileId" IS NULL
  )
);

-- The digital statement carries the confirmation, so it exists only with one.
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_ixbrl_confirmed" CHECK (
  "ixbrlFileId" IS NULL OR ("confirmedOn" IS NOT NULL AND "profitDecision" IS NOT NULL)
);
