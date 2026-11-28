import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { DEFAULT_CHART_OF_ACCOUNTS } from '../../src/lib/defaultChartOfAccounts';
import { addMember, createAccount, createTestContext } from './helpers';

const app = createApp();

const EXPECTED_GROUPS = DEFAULT_CHART_OF_ACCOUNTS.length;
const EXPECTED_ACCOUNTS = DEFAULT_CHART_OF_ACCOUNTS.reduce((sum, g) => sum + g.accounts.length, 0);

let cookie: string;
let companyId: string;

beforeEach(async () => {
  const ctx = await createTestContext('ADMIN');
  cookie = ctx.cookie;
  companyId = ctx.company.id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('POST /api/chart-of-accounts/initialize', () => {
  it('seeds the default Finnish chart for a fresh company', async () => {
    const res = await request(app)
      .post('/api/chart-of-accounts/initialize')
      .set('Cookie', cookie);
    expect(res.status).toBe(201);
    expect(res.body.data).toHaveLength(EXPECTED_GROUPS);

    const accountCount = await prisma.account.count({ where: { companyId } });
    const groupCount = await prisma.accountGroup.count({ where: { companyId } });
    expect(accountCount).toBe(EXPECTED_ACCOUNTS);
    expect(groupCount).toBe(EXPECTED_GROUPS);
  });

  it('refuses to re-initialize once the chart exists', async () => {
    await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', cookie);
    const res = await request(app)
      .post('/api/chart-of-accounts/initialize')
      .set('Cookie', cookie);
    expect(res.status).toBe(409);
  });
});

describe('account groups', () => {
  it('creates, updates, and lists groups ordered by main class then name', async () => {
    const created = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Myyntitilit', mainClass: 'REVENUE' });
    expect(created.status).toBe(201);
    expect(created.body.data.mainClass).toBe('REVENUE');

    const updated = await request(app)
      .put(`/api/account-groups/${created.body.data.id}`)
      .set('Cookie', cookie)
      .send({ name: 'Liikevaihto', mainClass: 'REVENUE' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.name).toBe('Liikevaihto');

    const list = await request(app).get('/api/account-groups').set('Cookie', cookie);
    expect(list.status).toBe(200);
    expect(list.body.data.map((g: { name: string }) => g.name)).toContain('Liikevaihto');
  });

  it('stores a sub-item that belongs to the main class and clears it when omitted', async () => {
    const created = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({
        name: 'Eläkekulut',
        mainClass: 'PERSONNEL_EXPENSES',
        incomeStatementSubItem: 'PENSION_EXPENSES',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.incomeStatementSubItem).toBe('PENSION_EXPENSES');

    // PUT is a full replace: no sub-item in the body means no sub-item.
    const cleared = await request(app)
      .put(`/api/account-groups/${created.body.data.id}`)
      .set('Cookie', cookie)
      .send({ name: 'Eläkekulut', mainClass: 'PERSONNEL_EXPENSES' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.incomeStatementSubItem).toBeNull();
  });

  it('rejects a sub-item of another main class with 400', async () => {
    const created = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({
        name: 'Väärä alakohta',
        mainClass: 'REVENUE',
        incomeStatementSubItem: 'PENSION_EXPENSES',
      });
    expect(created.status).toBe(400);

    const group = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Palkat', mainClass: 'PERSONNEL_EXPENSES' });
    const updated = await request(app)
      .put(`/api/account-groups/${group.body.data.id}`)
      .set('Cookie', cookie)
      .send({
        name: 'Palkat',
        mainClass: 'PERSONNEL_EXPENSES',
        incomeStatementSubItem: 'PLANNED_DEPRECIATION',
      });
    expect(updated.status).toBe(400);
  });

  it('stores a balance sheet item that belongs to the main class and clears it when omitted', async () => {
    const created = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({
        name: 'Poistoero',
        mainClass: 'ACCUMULATED_APPROPRIATIONS',
        balanceSheetItem: 'DEPRECIATION_DIFFERENCE',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.balanceSheetItem).toBe('DEPRECIATION_DIFFERENCE');
    expect(created.body.data.incomeStatementSubItem).toBeNull();

    const cleared = await request(app)
      .put(`/api/account-groups/${created.body.data.id}`)
      .set('Cookie', cookie)
      .send({ name: 'Poistoero', mainClass: 'ACCUMULATED_APPROPRIATIONS' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.balanceSheetItem).toBeNull();
  });

  it('rejects a balance sheet item of another main class with 400', async () => {
    const wrongSection = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Väärä erä', mainClass: 'FIXED_ASSETS', balanceSheetItem: 'CASH_AND_BANK' });
    expect(wrongSection.status).toBe(400);

    const onIncomeStatement = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Väärä laskelma', mainClass: 'REVENUE', balanceSheetItem: 'CASH_AND_BANK' });
    expect(onIncomeStatement.status).toBe(400);
  });

  it('accepts the main classes split out of appropriations and taxes', async () => {
    for (const mainClass of ['OTHER_OPERATING_INCOME', 'INCOME_TAXES', 'OTHER_DIRECT_TAXES']) {
      const res = await request(app)
        .post('/api/account-groups')
        .set('Cookie', cookie)
        .send({ name: `Ryhmä ${mainClass}`, mainClass });
      expect(res.status).toBe(201);
    }
    const gone = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Vanha luokka', mainClass: 'APPROPRIATIONS_AND_TAXES' });
    expect(gone.status).toBe(400);
  });

  it('rejects a duplicate group name with 409', async () => {
    await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Kulut', mainClass: 'OTHER_OPERATING_EXPENSES' });
    const dup = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Kulut', mainClass: 'OTHER_OPERATING_EXPENSES' });
    expect(dup.status).toBe(409);
  });

  it('blocks deleting a group that still has accounts', async () => {
    const group = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Pankki', mainClass: 'CURRENT_ASSETS' });
    await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ number: '1910', name: 'Pankkitili', accountGroupId: group.body.data.id });

    const del = await request(app)
      .delete(`/api/account-groups/${group.body.data.id}`)
      .set('Cookie', cookie);
    expect(del.status).toBe(409);
  });
});

describe('accounts', () => {
  it('creates an account, rejects a duplicate number, and filters by main class', async () => {
    const group = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Liikevaihto', mainClass: 'REVENUE' });

    const created = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ number: '3000', name: 'Myynti', accountGroupId: group.body.data.id });
    expect(created.status).toBe(201);
    expect(created.body.data.accountGroup.mainClass).toBe('REVENUE');

    const dup = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ number: '3000', name: 'Toinen myynti' });
    expect(dup.status).toBe(409);

    const byClass = await request(app)
      .get('/api/accounts')
      .query({ mainClass: 'REVENUE' })
      .set('Cookie', cookie);
    expect(byClass.status).toBe(200);
    expect(byClass.body.data).toHaveLength(1);
    expect(byClass.body.data[0].number).toBe('3000');
  });

  it("rejects an account group from another company with 400", async () => {
    const other = await createTestContext('ADMIN');
    const otherGroup = await request(app)
      .post('/api/account-groups')
      .set('Cookie', other.cookie)
      .send({ name: 'Vieras', mainClass: 'REVENUE' });
    const res = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ number: '3000', name: 'Myynti', accountGroupId: otherGroup.body.data.id });
    expect(res.status).toBe(400);
  });

  it('stores a default VAT rate, keeps 0 % apart from none, and clears it when omitted', async () => {
    const group = await request(app)
      .post('/api/account-groups')
      .set('Cookie', cookie)
      .send({ name: 'Liikevaihto', mainClass: 'REVENUE' });
    const sales = { number: '3000', name: 'Myynti', accountGroupId: group.body.data.id };

    const created = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ ...sales, defaultVatRate: 25.5 });
    expect(created.status).toBe(201);
    expect(created.body.data.defaultVatRate).toBe(25.5);

    const plain = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ number: '3030', name: 'Veroton myynti' });
    expect(plain.body.data.defaultVatRate).toBeNull();

    const put = (body: Record<string, unknown>) =>
      request(app).put(`/api/accounts/${created.body.data.id}`).set('Cookie', cookie).send(body);

    const zero = await put({ ...sales, defaultVatRate: 0 });
    expect(zero.status).toBe(200);
    expect(zero.body.data.defaultVatRate).toBe(0);

    // Both lists the chart of accounts view reads carry it.
    const list = await request(app).get('/api/accounts').set('Cookie', cookie);
    expect(list.body.data.map((a: { defaultVatRate: number | null }) => a.defaultVatRate)).toEqual([
      0,
      null,
    ]);
    const groups = await request(app).get('/api/account-groups').set('Cookie', cookie);
    expect(groups.body.data[0].accounts[0].defaultVatRate).toBe(0);

    // The update is a full replace: left out, the default is cleared.
    const cleared = await put(sales);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.defaultVatRate).toBeNull();
  });

  it('rejects a default VAT rate that is not one of the Finnish rates with 400', async () => {
    const res = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({ number: '3000', name: 'Myynti', defaultVatRate: 24 });
    expect(res.status).toBe(400);
  });

  it('blocks deleting an account referenced by a journal entry line', async () => {
    const account = await createAccount(companyId, 'Käytetty tili');
    const other = await createAccount(companyId, 'Vastatili');
    const user = await prisma.user.findFirstOrThrow({
      where: { memberships: { some: { companyId } } },
    });
    await prisma.journalEntry.create({
      data: {
        companyId,
        createdById: user.id,
        voucherType: 'MEMOVOUCHER',
        voucherNumber: 1,
        date: new Date('2025-01-15T00:00:00Z'),
        description: 'Testi',
        accountId: account.id,
        lines: {
          create: [
            { accountId: account.id, amount: 100, description: '', vatRate: 0, vatAmount: 0, type: 'debit' },
            { accountId: other.id, amount: 100, description: '', vatRate: 0, vatAmount: 0, type: 'credit' },
          ],
        },
      },
    });

    const del = await request(app)
      .delete(`/api/accounts/${account.id}`)
      .set('Cookie', cookie);
    expect(del.status).toBe(409);
  });

  it('deletes an unused account', async () => {
    const account = await createAccount(companyId, 'Käyttämätön');
    const del = await request(app).delete(`/api/accounts/${account.id}`).set('Cookie', cookie);
    expect(del.status).toBe(204);
  });
});

describe('VAT accounts', () => {
  it('are unset for a company that has not picked them', async () => {
    const res = await request(app).get('/api/chart-of-accounts/vat-accounts').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ vatReceivableAccountId: null, vatPayableAccountId: null });
  });

  it('are set to 1763 and 2939 when the default chart is seeded', async () => {
    await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', cookie);
    const res = await request(app).get('/api/chart-of-accounts/vat-accounts').set('Cookie', cookie);
    expect(res.status).toBe(200);

    const numberOf = async (id: string) =>
      (await prisma.account.findUniqueOrThrow({ where: { id } })).number;
    expect(await numberOf(res.body.data.vatReceivableAccountId)).toBe('1763');
    expect(await numberOf(res.body.data.vatPayableAccountId)).toBe('2939');
  });

  it('can be set and cleared', async () => {
    const receivable = await createAccount(companyId, 'Arvonlisäverosaaminen');
    const payable = await createAccount(companyId, 'Arvonlisäverovelka');
    const set = await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', cookie)
      .send({ vatReceivableAccountId: receivable.id, vatPayableAccountId: payable.id });
    expect(set.status).toBe(200);
    expect(set.body.data).toEqual({
      vatReceivableAccountId: receivable.id,
      vatPayableAccountId: payable.id,
    });

    const cleared = await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', cookie)
      .send({ vatReceivableAccountId: receivable.id, vatPayableAccountId: null });
    expect(cleared.status).toBe(200);
    const read = await request(app).get('/api/chart-of-accounts/vat-accounts').set('Cookie', cookie);
    expect(read.body.data).toEqual({
      vatReceivableAccountId: receivable.id,
      vatPayableAccountId: null,
    });
  });

  it('belong to one company and leave other companies untouched', async () => {
    const receivable = await createAccount(companyId, 'Arvonlisäverosaaminen');
    await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', cookie)
      .send({ vatReceivableAccountId: receivable.id, vatPayableAccountId: null });

    const other = await createTestContext('ADMIN');
    const res = await request(app)
      .get('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', other.cookie);
    expect(res.body.data).toEqual({ vatReceivableAccountId: null, vatPayableAccountId: null });
  });

  it("rejects another company's account with 400", async () => {
    const other = await createTestContext('ADMIN');
    const foreign = await createAccount(other.company.id, 'Vieras tili');
    const res = await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', cookie)
      .send({ vatReceivableAccountId: foreign.id, vatPayableAccountId: null });
    expect(res.status).toBe(400);
  });

  it('lets a VIEWER read but not change them', async () => {
    const viewer = await addMember(companyId, 'VIEWER');
    const read = await request(app)
      .get('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', viewer.cookie);
    expect(read.status).toBe(200);
    const write = await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', viewer.cookie)
      .send({ vatReceivableAccountId: null, vatPayableAccountId: null });
    expect(write.status).toBe(403);
  });

  it('blocks deleting an account that is set as a VAT account', async () => {
    const payable = await createAccount(companyId, 'Arvonlisäverovelka');
    await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', cookie)
      .send({ vatReceivableAccountId: null, vatPayableAccountId: payable.id });

    const blocked = await request(app).delete(`/api/accounts/${payable.id}`).set('Cookie', cookie);
    expect(blocked.status).toBe(409);

    await request(app)
      .put('/api/chart-of-accounts/vat-accounts')
      .set('Cookie', cookie)
      .send({ vatReceivableAccountId: null, vatPayableAccountId: null });
    const freed = await request(app).delete(`/api/accounts/${payable.id}`).set('Cookie', cookie);
    expect(freed.status).toBe(204);
  });
});

describe('trade payables account', () => {
  const read = (as = cookie) =>
    request(app).get('/api/chart-of-accounts/trade-payables-account').set('Cookie', as);
  const write = (tradePayablesAccountId: string | null, as = cookie) =>
    request(app)
      .put('/api/chart-of-accounts/trade-payables-account')
      .set('Cookie', as)
      .send({ tradePayablesAccountId });

  it('is unset for a company that has not picked one', async () => {
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ tradePayablesAccountId: null });
  });

  it('is set to 2700 when the default chart is seeded', async () => {
    await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', cookie);
    const res = await read();
    const account = await prisma.account.findUniqueOrThrow({
      where: { id: res.body.data.tradePayablesAccountId },
    });
    expect(account.number).toBe('2700');
  });

  it("can be set and cleared, and refuses another company's account", async () => {
    const payables = await createAccount(companyId, 'Ostovelat');
    expect((await write(payables.id)).body.data).toEqual({ tradePayablesAccountId: payables.id });
    expect((await read()).body.data).toEqual({ tradePayablesAccountId: payables.id });
    expect((await write(null)).body.data).toEqual({ tradePayablesAccountId: null });

    const other = await createTestContext('ADMIN');
    const foreign = await createAccount(other.company.id, 'Vieras tili');
    expect((await write(foreign.id)).status).toBe(400);
  });

  it('lets a VIEWER read but not change it', async () => {
    const viewer = await addMember(companyId, 'VIEWER');
    expect((await read(viewer.cookie)).status).toBe(200);
    expect((await write(null, viewer.cookie)).status).toBe(403);
  });

  it('blocks deleting the account while it is set', async () => {
    const payables = await createAccount(companyId, 'Ostovelat');
    await write(payables.id);
    const blocked = await request(app).delete(`/api/accounts/${payables.id}`).set('Cookie', cookie);
    expect(blocked.status).toBe(409);
    await write(null);
    const freed = await request(app).delete(`/api/accounts/${payables.id}`).set('Cookie', cookie);
    expect(freed.status).toBe(204);
  });
});

describe('trade receivables account', () => {
  // A company of its own: the rest of the file seeds the shared one's chart.
  let own: Awaited<ReturnType<typeof createTestContext>>;
  beforeAll(async () => {
    own = await createTestContext('ADMIN');
  });

  const read = (as = own.cookie) =>
    request(app).get('/api/chart-of-accounts/trade-receivables-account').set('Cookie', as);
  const write = (tradeReceivablesAccountId: string | null, as = own.cookie) =>
    request(app)
      .put('/api/chart-of-accounts/trade-receivables-account')
      .set('Cookie', as)
      .send({ tradeReceivablesAccountId });

  it('is unset until the default chart is seeded, which sets it to 1700', async () => {
    expect((await read()).body.data).toEqual({ tradeReceivablesAccountId: null });
    await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', own.cookie);
    const res = await read();
    const account = await prisma.account.findUniqueOrThrow({
      where: { id: res.body.data.tradeReceivablesAccountId },
    });
    expect(account.number).toBe('1700');
  });

  it("can be set and cleared, and refuses another company's account", async () => {
    const receivables = await createAccount(own.company.id, 'Myyntisaamiset');
    expect((await write(receivables.id)).body.data).toEqual({
      tradeReceivablesAccountId: receivables.id,
    });
    expect((await write(null)).body.data).toEqual({ tradeReceivablesAccountId: null });
    const foreign = await createAccount(companyId, 'Vieras tili');
    expect((await write(foreign.id)).status).toBe(400);
  });

  it('lets a VIEWER read but not change it', async () => {
    const viewer = await addMember(own.company.id, 'VIEWER');
    expect((await read(viewer.cookie)).status).toBe(200);
    expect((await write(null, viewer.cookie)).status).toBe(403);
  });

  it('blocks deleting the account while it is set', async () => {
    const receivables = await createAccount(own.company.id, 'Myyntisaamiset');
    await write(receivables.id);
    const del = () =>
      request(app).delete(`/api/accounts/${receivables.id}`).set('Cookie', own.cookie);
    expect((await del()).status).toBe(409);
    await write(null);
    expect((await del()).status).toBe(204);
  });
});

describe('authorization and scoping', () => {
  it('forbids a VIEWER from creating chart entries', async () => {
    const viewer = await addMember(companyId, 'VIEWER');
    const res = await request(app)
      .post('/api/account-groups')
      .set('Cookie', viewer.cookie)
      .send({ name: 'Kielletty', mainClass: 'REVENUE' });
    expect(res.status).toBe(403);
  });

  it('allows a VIEWER to read the chart', async () => {
    await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', cookie);
    const viewer = await addMember(companyId, 'VIEWER');
    const res = await request(app).get('/api/accounts').set('Cookie', viewer.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(EXPECTED_ACCOUNTS);
  });

  it("does not expose another company's accounts", async () => {
    const account = await createAccount(companyId, 'Salainen');
    const other = await createTestContext('ADMIN');
    const res = await request(app)
      .get(`/api/accounts/${account.id}`)
      .set('Cookie', other.cookie);
    expect(res.status).toBe(404);
  });
});
