import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Role } from '../../src/generated/prisma/client';
import { prisma } from '../../src/lib/prisma';

// Creates an isolated company + user + membership + session directly in the
// test database. Returns the session cookie the HTTP tests authenticate with.
// `isAdmin` makes the user a company administrator, which is independent of
// the accounting role.
export async function createTestContext(role: Role = 'ADMIN', isAdmin = false) {
  const suffix = randomUUID().slice(0, 8);
  const company = await prisma.company.create({
    data: {
      name: `Test Co ${suffix}`,
      subscriptionStatus: 'ACTIVE',
      businessId: `test-${suffix}`,
      billingEmail: `billing-${suffix}@example.com`,
      billingAddress: 'Test Address 1',
      billingCity: 'Testville',
      billingPostalCode: '00000',
      billingCountry: 'Finland',
    },
  });
  await prisma.chartOfAccounts.create({ data: { companyId: company.id } });
  const user = await prisma.user.create({
    data: {
      firstName: 'Test',
      lastName: `User ${suffix}`,
      email: `test-${suffix}@example.com`,
      password_hash: 'not-a-real-hash',
      emailVerifiedAt: new Date(),
    },
  });
  await prisma.companyUser.create({
    data: { userId: user.id, companyId: company.id, role, isAdmin },
  });
  const token = randomBytes(24).toString('base64url');
  await prisma.session.create({
    data: {
      tokenHash: createHash('sha256').update(token).digest('hex'),
      userId: user.id,
      activeCompanyId: company.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return { company, user, cookie: `session=${token}` };
}

// Adds an extra member with the given role to an existing company, with their
// own session cookie.
export async function addMember(companyId: string, role: Role, isAdmin = false) {
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: {
      firstName: 'Member',
      lastName: `User ${suffix}`,
      email: `member-${suffix}@example.com`,
      password_hash: 'not-a-real-hash',
    },
  });
  await prisma.companyUser.create({ data: { userId: user.id, companyId, role, isAdmin } });
  const token = randomBytes(24).toString('base64url');
  await prisma.session.create({
    data: {
      tokenHash: createHash('sha256').update(token).digest('hex'),
      userId: user.id,
      activeCompanyId: companyId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return { user, cookie: `session=${token}` };
}

// A user who belongs to no company, as right after signing up, with a session
// that has no active company.
export async function createUserWithoutCompany() {
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: {
      firstName: 'Lone',
      lastName: `User ${suffix}`,
      email: `lone-${suffix}@example.com`,
      password_hash: 'not-a-real-hash',
    },
  });
  const token = randomBytes(24).toString('base64url');
  await prisma.session.create({
    data: {
      tokenHash: createHash('sha256').update(token).digest('hex'),
      userId: user.id,
      activeCompanyId: null,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return { user, cookie: `session=${token}` };
}

export async function createCostCenter(companyId: string, code: string, name = `Kustannuspaikka ${code}`) {
  return prisma.costCenter.create({ data: { companyId, code, name } });
}

// Account numbers are unique per company; randomize to avoid collisions.
export async function createAccount(companyId: string, name: string, accountGroupId?: string) {
  const chart = await prisma.chartOfAccounts.findUniqueOrThrow({ where: { companyId } });
  return prisma.account.create({
    data: {
      number: String(Math.floor(Math.random() * 900_000_000) + 100_000_000),
      name,
      companyId,
      chartOfAccountsId: chart.id,
      ...(accountGroupId ? { accountGroupId } : {}),
    },
  });
}

// An account a bank account may be linked to: one in a group of the balance
// sheet item CASH_AND_BANK ("Rahat ja pankkisaamiset"), created on first use.
export async function createCashAndBankAccount(companyId: string, name: string) {
  const chart = await prisma.chartOfAccounts.findUniqueOrThrow({ where: { companyId } });
  const groupName = 'Rahat ja pankkisaamiset';
  const group = await prisma.accountGroup.upsert({
    where: { companyId_name: { companyId, name: groupName } },
    update: {},
    create: {
      name: groupName,
      mainClass: 'CURRENT_ASSETS',
      balanceSheetItem: 'CASH_AND_BANK',
      companyId,
      chartOfAccountsId: chart.id,
    },
  });
  return createAccount(companyId, name, group.id);
}

// A supplier with only a name, as the purchase invoice tests need one.
export async function createSupplier(companyId: string, name = 'Toimittaja Oy') {
  return prisma.supplier.create({ data: { companyId, name } });
}

// A customer with only a name (and what is given), as the sales invoice tests
// need one.
export async function createCustomer(
  companyId: string,
  data: { name?: string; country?: string; businessId?: string; vatNumber?: string; paymentTermDays?: number } = {},
) {
  return prisma.customer.create({ data: { companyId, name: 'Asiakas Oy', ...data } });
}

// A bank account in use, on a cash and bank account of its own. IBANs are
// unique per company, so a company gets one per IBAN.
export async function createBankAccount(
  companyId: string,
  iban = 'FI2112345600000785',
  bic: string | null = 'NDEAFIHH',
) {
  const account = await createCashAndBankAccount(companyId, `Pankkitili ${iban}`);
  return prisma.bankAccount.create({
    data: { companyId, name: `Tili ${iban}`, iban, bic, accountId: account.id },
  });
}
