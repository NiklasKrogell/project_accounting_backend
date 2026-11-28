import type { Prisma } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/AppError';

// Settings of a company's invoicing (see sales-invoice.service.ts). Like the
// company settings they belong to the company and the row is created lazily:
// no row means DEFAULT_SALES_SETTINGS.
//
// nextInvoiceNumber is also the counter of the invoice number series: sending
// an invoice takes it and moves it on under the row's lock (takeInvoiceNumber),
// so two invoices sent at once never get the same number.
export interface SalesSettings {
  // What a new invoice's payment term is when its customer has none.
  defaultPaymentTermDays: number;
  // The penalty interest (viivästyskorko) printed on new invoices, in percent.
  penaltyInterestRate: number;
  // The bank account a new invoice is paid to, when it names none.
  defaultBankAccountId: string | null;
  // The number the next invoice or credit note sent gets.
  nextInvoiceNumber: number;
}

export type SalesSettingsPatch = {
  [K in keyof SalesSettings]?: SalesSettings[K] | undefined;
};

// Keep in step with the column defaults on the SalesSettings model. The
// penalty interest is only a starting value: the statutory rate follows the
// reference rate, which changes twice a year.
export const DEFAULT_SALES_SETTINGS: SalesSettings = {
  defaultPaymentTermDays: 14,
  penaltyInterestRate: 11.5,
  defaultBankAccountId: null,
  nextInvoiceNumber: 1000,
};

// The smallest number the series may continue from. An invoice's reference
// number is built from its number (see finnishReference), and a reference
// needs at least three digits before its check digit.
export const MIN_INVOICE_NUMBER = 100;

function toSalesSettings(row: SalesSettings | null): SalesSettings {
  if (!row) return DEFAULT_SALES_SETTINGS;
  return {
    defaultPaymentTermDays: row.defaultPaymentTermDays,
    penaltyInterestRate: row.penaltyInterestRate,
    defaultBankAccountId: row.defaultBankAccountId,
    nextInvoiceNumber: row.nextInvoiceNumber,
  };
}

// Creates the row if there is none and locks it for the rest of the
// transaction.
async function lockSettingsRow(tx: Prisma.TransactionClient, companyId: string): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "SalesSettings" ("companyId", "updatedAt") VALUES (${companyId}, now())
    ON CONFLICT ("companyId") DO NOTHING`;
  await tx.$queryRaw`
    SELECT 1 FROM "SalesSettings" WHERE "companyId" = ${companyId} FOR UPDATE`;
}

export const salesSettingsService = {
  async get(companyId: string, client: Prisma.TransactionClient = prisma): Promise<SalesSettings> {
    const row = await client.salesSettings.findUnique({ where: { companyId } });
    return toSalesSettings(row);
  },

  // Partial update. The default bank account must be the company's and in use.
  // The number series can be moved on (say, to continue from another program's)
  // but never back over a number already used, or two invoices would share it.
  async update(companyId: string, patch: SalesSettingsPatch): Promise<SalesSettings> {
    return prisma.$transaction(async (tx) => {
      await lockSettingsRow(tx, companyId);
      if (patch.defaultBankAccountId) {
        const bankAccount = await tx.bankAccount.findFirst({
          where: { id: patch.defaultBankAccountId, companyId },
          select: { isActive: true },
        });
        if (!bankAccount) throw AppError.badRequest('Bank account does not exist in this company');
        if (!bankAccount.isActive) throw AppError.badRequest('Bank account is not in use');
      }
      if (patch.nextInvoiceNumber !== undefined) {
        const { _max } = await tx.salesInvoice.aggregate({
          where: { companyId },
          _max: { invoiceNumber: true },
        });
        const used = _max.invoiceNumber;
        if (used !== null && patch.nextInvoiceNumber <= used) {
          throw AppError.badRequest(
            `The next invoice number must be greater than ${used}, the last one used`,
          );
        }
      }
      const data = {
        ...(patch.defaultPaymentTermDays !== undefined && {
          defaultPaymentTermDays: patch.defaultPaymentTermDays,
        }),
        ...(patch.penaltyInterestRate !== undefined && {
          penaltyInterestRate: patch.penaltyInterestRate,
        }),
        ...(patch.defaultBankAccountId !== undefined && {
          defaultBankAccountId: patch.defaultBankAccountId,
        }),
        ...(patch.nextInvoiceNumber !== undefined && {
          nextInvoiceNumber: patch.nextInvoiceNumber,
        }),
      };
      const row = await tx.salesSettings.update({ where: { companyId }, data });
      return toSalesSettings(row);
    });
  },
};

// Takes the next number of the company's invoice series in the caller's
// transaction. The upsert's row lock serializes concurrent sends; a number
// once taken is never given again, since a sent invoice is never deleted.
export async function takeInvoiceNumber(
  tx: Prisma.TransactionClient,
  companyId: string,
): Promise<number> {
  const row = await tx.salesSettings.upsert({
    where: { companyId },
    create: { companyId, nextInvoiceNumber: DEFAULT_SALES_SETTINGS.nextInvoiceNumber + 1 },
    update: { nextInvoiceNumber: { increment: 1 } },
    select: { nextInvoiceNumber: true },
  });
  return row.nextInvoiceNumber - 1;
}
