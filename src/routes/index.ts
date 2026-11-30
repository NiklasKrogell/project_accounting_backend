import { Router } from 'express';
import type { Request, Response } from 'express';
import { healthRoutes } from './health.routes';
import { authRoutes } from './auth/auth.routes';
import { companyRoutes } from './company/company.routes';
import { userSettingsRoutes } from './auth/user-settings.routes';
import { companySettingsRoutes } from './company/company-settings.routes';
import { companyInfoRoutes } from './company/company-info.routes';
import { companyUserRoutes } from './company/company-user.routes';
import { companyInvitationRoutes } from './company/company-invitation.routes';
import { invitationRoutes } from './auth/invitation.routes';
import { fiscalYearRoutes } from './accounting/fiscal-year.routes';
import { accountingPeriodRoutes } from './accounting/accounting-period.routes';
import { journalEntryRoutes } from './accounting/journal-entry.routes';
import { accountGroupRoutes } from './accounting/account-group.routes';
import { accountRoutes } from './accounting/account.routes';
import { bankAccountRoutes } from './banking/bank-account.routes';
import { bankStatementRoutes } from './banking/bank-statement.routes';
import { costCenterRoutes } from './accounting/cost-center.routes';
import { supplierRoutes } from './purchases/supplier.routes';
import { financialStatementRoutes } from './statements/financial-statement.routes';
import { purchaseInvoiceRoutes } from './purchases/purchase-invoice.routes';
import { customerRoutes } from './sales/customer.routes';
import { salesInvoiceRoutes } from './sales/sales-invoice.routes';
import { salesSettingsRoutes } from './sales/sales-settings.routes';
import { chartOfAccountsRoutes } from './accounting/chart-of-accounts.routes';
import { generalLedgerRoutes } from './reports/general-ledger.routes';
import { incomeStatementRoutes } from './reports/income-statement.routes';
import { balanceSheetRoutes } from './reports/balance-sheet.routes';
import { storedFileRoutes } from './files/stored-file.routes';
import { requireAuth } from '../middleware/requireAuth';
import { requirePasswordChanged } from '../middleware/requirePasswordChanged';
import { requireActiveSubscription } from '../middleware/requireActiveSubscription';

export const routes = Router();

// Public
routes.use('/health', healthRoutes);

// Auth & account management (own gating rules inside)
routes.use('/api/auth', authRoutes);
routes.use('/api/companies', companyRoutes);
// Personal settings follow the user across companies, so they sit outside the
// paywall. Company settings are company data and mount on the gated router.
routes.use('/api/settings/user', userSettingsRoutes);
// So is the user's inbox: invitations reach a user who has no company yet.
routes.use('/api/invitations', invitationRoutes);

// --- Everything below is the paywalled application area. ---
// All future accounting data routes mount behind this same gate and must scope
// every query by req.auth.membership.companyId.
const gated = Router();
gated.use(requireAuth, requirePasswordChanged, requireActiveSubscription);

// Stand-in endpoint proving the gate works until real domain routes exist.
gated.get('/ping', (req: Request, res: Response) => {
  const membership = req.auth!.membership!;
  res.json({
    data: { ok: true, companyId: membership.companyId, role: membership.role },
  });
});

gated.use('/settings/company/info', companyInfoRoutes);
gated.use('/settings/company/users', companyUserRoutes);
gated.use('/settings/company/invitations', companyInvitationRoutes);
gated.use('/settings/company', companySettingsRoutes);
gated.use('/settings/sales', salesSettingsRoutes);
gated.use('/fiscal-years', fiscalYearRoutes);
gated.use('/accounting-periods', accountingPeriodRoutes);
gated.use('/journal-entries', journalEntryRoutes);
gated.use('/general-ledger', generalLedgerRoutes);
gated.use('/income-statement', incomeStatementRoutes);
gated.use('/balance-sheet', balanceSheetRoutes);
gated.use('/financial-statements', financialStatementRoutes);
gated.use('/chart-of-accounts', chartOfAccountsRoutes);
gated.use('/account-groups', accountGroupRoutes);
gated.use('/accounts', accountRoutes);
gated.use('/bank-accounts', bankAccountRoutes);
gated.use('/bank-statements', bankStatementRoutes);
gated.use('/cost-centers', costCenterRoutes);
gated.use('/suppliers', supplierRoutes);
gated.use('/purchase-invoices', purchaseInvoiceRoutes);
gated.use('/customers', customerRoutes);
gated.use('/sales-invoices', salesInvoiceRoutes);
gated.use('/files', storedFileRoutes);

routes.use('/api', gated);
