-- CreateEnum
CREATE TYPE "SalesInvoiceKind" AS ENUM ('INVOICE', 'CREDIT_NOTE');

-- CreateEnum
CREATE TYPE "SalesInvoiceStatus" AS ENUM ('DRAFT', 'SENT', 'PAID', 'CREDITED');

-- CreateEnum
CREATE TYPE "SalesVatReason" AS ENUM ('REVERSE_CHARGE_FI', 'EU_GOODS', 'EU_SERVICES', 'EXPORT', 'EXEMPT');

-- AlterTable
ALTER TABLE "BankAccount" ADD COLUMN     "bic" TEXT;

-- AlterTable
ALTER TABLE "ChartOfAccounts" ADD COLUMN     "tradeReceivablesAccountId" TEXT;

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "businessId" TEXT,
    "vatNumber" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "streetAddress" TEXT,
    "postalCode" TEXT,
    "city" TEXT,
    "country" TEXT NOT NULL DEFAULT 'FI',
    "eInvoiceAddress" TEXT,
    "eInvoiceOperator" TEXT,
    "paymentTermDays" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesInvoice" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "SalesInvoiceKind" NOT NULL DEFAULT 'INVOICE',
    "customerId" TEXT NOT NULL,
    "creditedInvoiceId" TEXT,
    "invoiceNumber" INTEGER,
    "paymentReference" TEXT,
    "invoiceDate" DATE NOT NULL,
    "deliveryDate" DATE,
    "dueDate" DATE NOT NULL,
    "paymentTermDays" INTEGER NOT NULL,
    "penaltyInterestRate" DOUBLE PRECISION NOT NULL,
    "buyerReference" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "bankAccountId" TEXT,
    "iban" TEXT,
    "bic" TEXT,
    "buyerName" TEXT,
    "buyerBusinessId" TEXT,
    "buyerVatNumber" TEXT,
    "buyerStreetAddress" TEXT,
    "buyerPostalCode" TEXT,
    "buyerCity" TEXT,
    "buyerCountry" TEXT,
    "sellerName" TEXT,
    "sellerBusinessId" TEXT,
    "sellerVatNumber" TEXT,
    "sellerStreetAddress" TEXT,
    "sellerPostalCode" TEXT,
    "sellerCity" TEXT,
    "sellerCountry" TEXT,
    "totalAmount" DOUBLE PRECISION NOT NULL,
    "status" "SalesInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "journalEntryId" TEXT,
    "createdById" TEXT NOT NULL,
    "issuedById" TEXT,
    "issuedAt" TIMESTAMP(3),
    "paidById" TEXT,
    "paidAt" TIMESTAMP(3),
    "paymentDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesInvoiceLine" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "salesInvoiceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "quantity" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '',
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "discountPercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "vatRate" DOUBLE PRECISION NOT NULL,
    "vatReason" "SalesVatReason",
    "accountId" TEXT NOT NULL,
    "costCenterId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "vatAmount" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "SalesInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesSettings" (
    "companyId" TEXT NOT NULL,
    "defaultPaymentTermDays" INTEGER NOT NULL DEFAULT 14,
    "penaltyInterestRate" DOUBLE PRECISION NOT NULL DEFAULT 11.5,
    "defaultBankAccountId" TEXT,
    "nextInvoiceNumber" INTEGER NOT NULL DEFAULT 1000,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesSettings_pkey" PRIMARY KEY ("companyId")
);

-- CreateIndex
CREATE INDEX "Customer_companyId_name_idx" ON "Customer"("companyId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_companyId_businessId_key" ON "Customer"("companyId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesInvoice_journalEntryId_key" ON "SalesInvoice"("journalEntryId");

-- CreateIndex
CREATE INDEX "SalesInvoice_companyId_invoiceDate_idx" ON "SalesInvoice"("companyId", "invoiceDate");

-- CreateIndex
CREATE INDEX "SalesInvoice_companyId_status_dueDate_idx" ON "SalesInvoice"("companyId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "SalesInvoice_customerId_idx" ON "SalesInvoice"("customerId");

-- CreateIndex
CREATE INDEX "SalesInvoice_creditedInvoiceId_idx" ON "SalesInvoice"("creditedInvoiceId");

-- CreateIndex
CREATE INDEX "SalesInvoice_bankAccountId_idx" ON "SalesInvoice"("bankAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesInvoice_companyId_invoiceNumber_key" ON "SalesInvoice"("companyId", "invoiceNumber");

-- CreateIndex
CREATE INDEX "SalesInvoiceLine_salesInvoiceId_position_idx" ON "SalesInvoiceLine"("salesInvoiceId", "position");

-- CreateIndex
CREATE INDEX "SalesInvoiceLine_accountId_idx" ON "SalesInvoiceLine"("accountId");

-- CreateIndex
CREATE INDEX "SalesInvoiceLine_costCenterId_idx" ON "SalesInvoiceLine"("costCenterId");

-- AddForeignKey
ALTER TABLE "ChartOfAccounts" ADD CONSTRAINT "ChartOfAccounts_tradeReceivablesAccountId_fkey" FOREIGN KEY ("tradeReceivablesAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_creditedInvoiceId_fkey" FOREIGN KEY ("creditedInvoiceId") REFERENCES "SalesInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoiceLine" ADD CONSTRAINT "SalesInvoiceLine_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoiceLine" ADD CONSTRAINT "SalesInvoiceLine_salesInvoiceId_fkey" FOREIGN KEY ("salesInvoiceId") REFERENCES "SalesInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoiceLine" ADD CONSTRAINT "SalesInvoiceLine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesInvoiceLine" ADD CONSTRAINT "SalesInvoiceLine_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesSettings" ADD CONSTRAINT "SalesSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesSettings" ADD CONSTRAINT "SalesSettings_defaultBankAccountId_fkey" FOREIGN KEY ("defaultBankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A sales invoice has its sales entry exactly once it is sent: while SENT,
-- PAID or CREDITED (see src/services/sales-invoice.service.ts).
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_entry_matches_status"
    CHECK (("journalEntryId" IS NOT NULL) = ("status" <> 'DRAFT'));

-- A number is taken from the series only when the invoice is sent, so a draft
-- never has one and a sent invoice always has.
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_number_matches_status"
    CHECK (("invoiceNumber" IS NULL) = ("status" = 'DRAFT'));

-- A credit note credits exactly one invoice; an invoice credits none.
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_credited_matches_kind"
    CHECK (("creditedInvoiceId" IS NOT NULL) = ("kind" = 'CREDIT_NOTE'));

-- Existing companies on the default chart get its trade receivables account,
-- 1700 Myyntisaamiset, as new ones do in chartOfAccountsService.initializeDefault.
-- Only where 1700 is still in a group classified as trade receivables, so a
-- company that has made the number into something else is left to choose.
UPDATE "ChartOfAccounts" c
SET "tradeReceivablesAccountId" = a."id"
FROM "Account" a
JOIN "AccountGroup" g ON g."id" = a."accountGroupId"
WHERE a."companyId" = c."companyId"
  AND a."number" = '1700'
  AND g."balanceSheetItem" = 'SHORT_TERM_TRADE_RECEIVABLES'
  AND c."tradeReceivablesAccountId" IS NULL;
