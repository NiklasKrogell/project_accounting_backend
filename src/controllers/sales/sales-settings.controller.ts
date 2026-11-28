import type { Request, Response } from 'express';
import { z } from 'zod';
import { MIN_INVOICE_NUMBER, salesSettingsService } from '../../services/sales/sales-settings.service';
import { fromCents, toCents } from '../../lib/money';

// Partial update; unknown keys are rejected so a typo can't pass silently.
const salesSettingsPatchSchema = z
  .object({
    defaultPaymentTermDays: z.number().int().min(0).max(365),
    // A percentage to two decimals, like a VAT rate.
    penaltyInterestRate: z
      .number()
      .min(0)
      .max(100)
      .transform((v) => fromCents(toCents(v))),
    defaultBankAccountId: z.string().uuid().nullable(),
    nextInvoiceNumber: z.number().int().min(MIN_INVOICE_NUMBER).max(999_999_999),
  })
  .partial()
  .strict();

// Always the active company's settings: the company comes from the session's
// membership, never from the request.
export const salesSettingsController = {
  async get(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    res.json({ data: await salesSettingsService.get(companyId) });
  },

  async update(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const patch = salesSettingsPatchSchema.parse(req.body);
    res.json({ data: await salesSettingsService.update(companyId, patch) });
  },
};
