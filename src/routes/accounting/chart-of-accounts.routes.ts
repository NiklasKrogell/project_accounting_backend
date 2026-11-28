import { Router } from 'express';
import { chartOfAccountsController } from '../../controllers/accounting/chart-of-accounts.controller';
import { roleAtLeast } from '../../middleware/requireRole';
import { asyncHandler } from '../../lib/asyncHandler';

// Mounted on the gated router (requireAuth + requireActiveSubscription).
// One-shot seeding of the default Finnish chart for a fresh company, the
// chart's VAT accounts and its trade payables and receivables accounts.
export const chartOfAccountsRoutes = Router();

chartOfAccountsRoutes.post(
  '/initialize',
  roleAtLeast('LEDGER'),
  asyncHandler(chartOfAccountsController.initialize),
);
chartOfAccountsRoutes.get(
  '/vat-accounts',
  roleAtLeast('VIEWER'),
  asyncHandler(chartOfAccountsController.getVatAccounts),
);
chartOfAccountsRoutes.put(
  '/vat-accounts',
  roleAtLeast('LEDGER'),
  asyncHandler(chartOfAccountsController.setVatAccounts),
);
chartOfAccountsRoutes.get(
  '/trade-payables-account',
  roleAtLeast('VIEWER'),
  asyncHandler(chartOfAccountsController.getTradePayablesAccount),
);
chartOfAccountsRoutes.put(
  '/trade-payables-account',
  roleAtLeast('LEDGER'),
  asyncHandler(chartOfAccountsController.setTradePayablesAccount),
);
chartOfAccountsRoutes.get(
  '/trade-receivables-account',
  roleAtLeast('VIEWER'),
  asyncHandler(chartOfAccountsController.getTradeReceivablesAccount),
);
chartOfAccountsRoutes.put(
  '/trade-receivables-account',
  roleAtLeast('LEDGER'),
  asyncHandler(chartOfAccountsController.setTradeReceivablesAccount),
);
