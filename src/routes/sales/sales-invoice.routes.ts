import { Router } from 'express';
import { salesInvoiceController } from '../../controllers/sales/sales-invoice.controller';
import { roleAtLeast } from '../../middleware/requireRole';
import { asyncHandler } from '../../lib/asyncHandler';

// Mounted on the gated router (requireAuth + requireActiveSubscription).
// VIEWER and above read the company's sales invoices and credit notes; LEDGER
// and above write drafts, send them (booking them), mark them paid and make
// credit notes — the same split as for purchase invoices. Whether a send may
// be booked on its invoice date is up to the fiscal guards.
export const salesInvoiceRoutes = Router();

salesInvoiceRoutes.get('/', roleAtLeast('VIEWER'), asyncHandler(salesInvoiceController.list));
salesInvoiceRoutes.post('/', roleAtLeast('LEDGER'), asyncHandler(salesInvoiceController.create));
salesInvoiceRoutes.get('/:id', roleAtLeast('VIEWER'), asyncHandler(salesInvoiceController.get));
salesInvoiceRoutes.put('/:id', roleAtLeast('LEDGER'), asyncHandler(salesInvoiceController.update));
salesInvoiceRoutes.delete(
  '/:id',
  roleAtLeast('LEDGER'),
  asyncHandler(salesInvoiceController.remove),
);
salesInvoiceRoutes.post(
  '/:id/status',
  roleAtLeast('LEDGER'),
  asyncHandler(salesInvoiceController.setStatus),
);
salesInvoiceRoutes.post(
  '/:id/credit-note',
  roleAtLeast('LEDGER'),
  asyncHandler(salesInvoiceController.createCreditNote),
);
