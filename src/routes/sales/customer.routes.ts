import { Router } from 'express';
import { customerController } from '../../controllers/sales/customer.controller';
import { roleAtLeast } from '../../middleware/requireRole';
import { asyncHandler } from '../../lib/asyncHandler';

// Mounted on the gated router (requireAuth + requireActiveSubscription).
// VIEWER and above read the company's customers, LEDGER and above manage them
// — the same split as for the sales invoices to them.
export const customerRoutes = Router();

customerRoutes.get('/', roleAtLeast('VIEWER'), asyncHandler(customerController.list));
customerRoutes.post('/', roleAtLeast('LEDGER'), asyncHandler(customerController.create));
customerRoutes.get('/:id', roleAtLeast('VIEWER'), asyncHandler(customerController.get));
customerRoutes.put('/:id', roleAtLeast('LEDGER'), asyncHandler(customerController.update));
customerRoutes.delete('/:id', roleAtLeast('LEDGER'), asyncHandler(customerController.remove));
