import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { parseDateOnly } from '../../src/lib/dateOnly';
import { finnishReference, isValidPaymentReference } from '../../src/lib/paymentReference';
import { accountingPeriodService } from '../../src/services/accounting/accounting-period.service';
import { fiscalYearService } from '../../src/services/accounting/fiscal-year.service';
import {
  addMember,
  createAccount,
  createBankAccount,
  createCostCenter,
  createCustomer,
  createTestContext,
} from './helpers';

const app = createApp();

type TestContext = Awaited<ReturnType<typeof createTestContext>>;

// The suite's company has FY 2025 with monthly periods, February closed, both
// VAT accounts and the trade receivables account set, a default bank account
// in the sales settings, and the business ID 2345678-0 (VAT number
// FI23456780).
let cookie: string;
let companyId: string;
let other: TestContext;
let salesAccountId: string;
let vatReceivableAccountId: string;
let vatPayableAccountId: string;
let receivablesAccountId: string;
let bankAccountId: string;
let customerId: string;
let germanCustomerId: string;

const SELLER_BUSINESS_ID = '2345678-0';

// A draft of 2 × 50,00 + 25,5 % VAT in March.
function invoiceBody(overrides: Record<string, unknown> = {}) {
  return {
    customerId,
    invoiceDate: '2025-03-10',
    lines: [
      {
        description: 'Konsultointi',
        quantity: 2,
        unit: 'h',
        unitPrice: 50,
        vatRate: 25.5,
        accountId: salesAccountId,
      },
    ],
    ...overrides,
  };
}

const postInvoice = (body: Record<string, unknown>, as = cookie) =>
  request(app).post('/api/sales-invoices').set('Cookie', as).send(body);
const putInvoice = (id: string, body: Record<string, unknown>, as = cookie) =>
  request(app).put(`/api/sales-invoices/${id}`).set('Cookie', as).send(body);
const getInvoice = (id: string, as = cookie) =>
  request(app).get(`/api/sales-invoices/${id}`).set('Cookie', as);
const listInvoices = (query: Record<string, string> = {}, as = cookie) =>
  request(app).get('/api/sales-invoices').query(query).set('Cookie', as);
const deleteInvoice = (id: string, as = cookie) =>
  request(app).delete(`/api/sales-invoices/${id}`).set('Cookie', as);
const setStatus = (id: string, body: Record<string, unknown>, as = cookie) =>
  request(app).post(`/api/sales-invoices/${id}/status`).set('Cookie', as).send(body);
const creditNote = (id: string, invoiceDate = '2025-03-20', as = cookie) =>
  request(app)
    .post(`/api/sales-invoices/${id}/credit-note`)
    .set('Cookie', as)
    .send({ invoiceDate });
const getEntry = (id: string) =>
  request(app).get(`/api/journal-entries/${id}`).set('Cookie', cookie);

const SEND = { status: 'SENT' };

interface Line {
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  vatRate: number;
  accountId: string;
  amount: number;
  vatAmount: number;
}

interface Invoice {
  id: string;
  kind: string;
  status: string;
  customerId: string;
  invoiceNumber: number | null;
  paymentReference: string | null;
  journalEntryId: string | null;
  totalAmount: number;
  lines: Line[];
}

async function draft(overrides: Record<string, unknown> = {}, as = cookie): Promise<Invoice> {
  const res = await postInvoice(invoiceBody(overrides), as);
  expect(res.status).toBe(201);
  return res.body.data as Invoice;
}

async function sent(overrides: Record<string, unknown> = {}): Promise<Invoice> {
  const invoice = await draft(overrides);
  const res = await setStatus(invoice.id, SEND);
  expect(res.status).toBe(200);
  return res.body.data as Invoice;
}

async function nextNumber(): Promise<number> {
  const res = await request(app).get('/api/settings/sales').set('Cookie', cookie);
  return res.body.data.nextInvoiceNumber as number;
}

// The rows of a body as the PUT takes them back, from an invoice read.
const bodyLines = (invoice: Invoice) =>
  invoice.lines.map(({ description, quantity, unit, unitPrice, vatRate, accountId }) => ({
    description,
    quantity,
    unit,
    unitPrice,
    vatRate,
    accountId,
  }));

beforeAll(async () => {
  const ctx = await createTestContext('ADMIN');
  cookie = ctx.cookie;
  companyId = ctx.company.id;
  other = await createTestContext('ADMIN');

  await prisma.company.update({
    where: { id: companyId },
    data: { businessId: SELLER_BUSINESS_ID, name: 'Myyjä Oy' },
  });
  salesAccountId = (await createAccount(companyId, 'Myynti')).id;
  vatReceivableAccountId = (await createAccount(companyId, 'Arvonlisäverosaaminen')).id;
  vatPayableAccountId = (await createAccount(companyId, 'Arvonlisäverovelka')).id;
  receivablesAccountId = (await createAccount(companyId, 'Myyntisaamiset')).id;
  await prisma.chartOfAccounts.update({
    where: { companyId },
    data: {
      vatReceivableAccountId,
      vatPayableAccountId,
      tradeReceivablesAccountId: receivablesAccountId,
    },
  });
  bankAccountId = (await createBankAccount(companyId)).id;
  await prisma.salesSettings.create({ data: { companyId, defaultBankAccountId: bankAccountId } });
  customerId = (
    await createCustomer(companyId, {
      name: 'Asiakas Oy',
      businessId: '1234567-1',
      vatNumber: 'FI12345671',
    })
  ).id;
  germanCustomerId = (
    await createCustomer(companyId, {
      name: 'Kunde GmbH',
      country: 'DE',
      vatNumber: 'DE123456789',
    })
  ).id;

  const fy = await fiscalYearService.create(companyId, {
    startDate: parseDateOnly('2025-01-01'),
    endDate: parseDateOnly('2025-12-31'),
    granularity: 'MONTH',
  });
  const february = fy.periods.find((p) => p.index === 2)!;
  await accountingPeriodService.closePeriod(companyId, february.id);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('sales invoice drafts', () => {
  it('creates a draft with its rows worked out and the defaults filled in', async () => {
    const res = await postInvoice(
      invoiceBody({
        deliveryDate: '2025-03-07',
        buyerReference: 'PO-77',
        description: 'Maaliskuu',
        lines: [
          { description: 'Työ', quantity: 2, unit: 'h', unitPrice: 50, vatRate: 25.5, accountId: salesAccountId, amount: 1 },
          { description: 'Kirja', quantity: 3, unitPrice: 19.9, discountPercent: 10, vatRate: 10, accountId: salesAccountId },
        ],
      }),
    );
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      kind: 'INVOICE',
      status: 'DRAFT',
      customerId,
      customer: { id: customerId, name: 'Asiakas Oy' },
      creditedInvoiceId: null,
      invoiceNumber: null,
      paymentReference: null,
      invoiceDate: '2025-03-10',
      deliveryDate: '2025-03-07',
      // The sales settings' 14 days and penalty interest.
      paymentTermDays: 14,
      dueDate: '2025-03-24',
      penaltyInterestRate: 11.5,
      bankAccountId,
      iban: null,
      buyer: null,
      seller: null,
      buyerReference: 'PO-77',
      description: 'Maaliskuu',
      journalEntryId: null,
      // 100,00 + 25,50 and 53,73 + 5,37.
      netTotal: 153.73,
      vatTotal: 30.87,
      grossTotal: 184.6,
      totalAmount: 184.6,
      creditNotes: [],
      creditedTotal: 0,
    });
    expect(res.body.data.lines).toMatchObject([
      { description: 'Työ', quantity: 2, unit: 'h', unitPrice: 50, discountPercent: 0, amount: 100, vatAmount: 25.5, vatReason: null },
      { description: 'Kirja', quantity: 3, unit: '', unitPrice: 19.9, discountPercent: 10, amount: 53.73, vatAmount: 5.37 },
    ]);
  });

  it("takes the customer's payment term, or the one given", async () => {
    const monthly = await createCustomer(companyId, { name: 'Kuukausi Oy', paymentTermDays: 30 });
    const own = await draft({ customerId: monthly.id });
    expect(own).toMatchObject({ paymentTermDays: 30, dueDate: '2025-04-09' });
    const given = await draft({ customerId: monthly.id, paymentTermDays: 7, penaltyInterestRate: 8 });
    expect(given).toMatchObject({ paymentTermDays: 7, dueDate: '2025-03-17', penaltyInterestRate: 8 });
    const none = await draft({ bankAccountId: null });
    expect(none).toMatchObject({ bankAccountId: null });
  });

  it('may have no rows yet', async () => {
    const res = await postInvoice(invoiceBody({ lines: [] }));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ lines: [], totalAmount: 0 });
  });

  it('replaces a draft, rows and all', async () => {
    const invoice = await draft();
    const res = await putInvoice(
      invoice.id,
      invoiceBody({
        invoiceDate: '2025-04-01',
        lines: [{ quantity: 1, unitPrice: 10, vatRate: 13.5, accountId: salesAccountId }],
      }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ invoiceDate: '2025-04-01', dueDate: '2025-04-15', totalAmount: 11.35 });
    expect(res.body.data.lines).toHaveLength(1);
    expect(await prisma.salesInvoiceLine.count({ where: { salesInvoiceId: invoice.id } })).toBe(1);
  });

  it('deletes a draft', async () => {
    const invoice = await draft();
    expect((await deleteInvoice(invoice.id)).status).toBe(204);
    expect((await getInvoice(invoice.id)).status).toBe(404);
  });

  it('validates the rows', async () => {
    const row = { quantity: 1, unitPrice: 10, vatRate: 25.5, accountId: salesAccountId };
    const bad = (line: Record<string, unknown>) => postInvoice(invoiceBody({ lines: [{ ...row, ...line }] }));
    expect((await bad({ quantity: 1.0001 })).status).toBe(400);
    expect((await bad({ unitPrice: 0.00001 })).status).toBe(400);
    expect((await bad({ quantity: 0 })).status).toBe(400);
    expect((await bad({ discountPercent: 100 })).status).toBe(400);
    expect((await bad({ vatReason: 'EXPORT' })).status).toBe(400);
    expect((await bad({ vatRate: 0 })).status).toBe(400);
    expect((await bad({ vatRate: 0, vatReason: 'NOPE' })).status).toBe(400);
    const zero = await bad({ vatRate: 0, vatReason: 'EXPORT' });
    expect(zero.status).toBe(201);
  });

  it("refuses another company's customer, account, cost center and bank account", async () => {
    const foreignCustomer = await createCustomer(other.company.id);
    const foreignAccount = await createAccount(other.company.id, 'Vieras');
    const foreignCostCenter = await createCostCenter(other.company.id, 'X1');
    const foreignBank = await createBankAccount(other.company.id);
    const row = { quantity: 1, unitPrice: 10, vatRate: 25.5, accountId: salesAccountId };
    expect((await postInvoice(invoiceBody({ customerId: foreignCustomer.id }))).status).toBe(400);
    expect(
      (await postInvoice(invoiceBody({ lines: [{ ...row, accountId: foreignAccount.id }] }))).status,
    ).toBe(400);
    expect(
      (await postInvoice(invoiceBody({ lines: [{ ...row, costCenterId: foreignCostCenter.id }] })))
        .status,
    ).toBe(400);
    expect((await postInvoice(invoiceBody({ bankAccountId: foreignBank.id }))).status).toBe(400);
  });

  it('refuses a VAT rate from a company that is not VAT-registered, which needs no reason for 0 %', async () => {
    const free = await createTestContext('LEDGER');
    await prisma.companySettings.create({ data: { companyId: free.company.id, vatRegistered: false } });
    const customer = await createCustomer(free.company.id);
    const account = await createAccount(free.company.id, 'Myynti');
    const body = (vatRate: number) => ({
      customerId: customer.id,
      invoiceDate: '2025-03-10',
      lines: [{ quantity: 1, unitPrice: 10, vatRate, accountId: account.id }],
    });
    expect((await postInvoice(body(25.5), free.cookie)).status).toBe(400);
    expect((await postInvoice(body(0), free.cookie)).status).toBe(201);
  });

  it("lets a VIEWER read but not write, and hides another company's invoices", async () => {
    const invoice = await draft();
    const viewer = await addMember(companyId, 'VIEWER');
    expect((await getInvoice(invoice.id, viewer.cookie)).status).toBe(200);
    expect((await listInvoices({}, viewer.cookie)).status).toBe(200);
    expect((await postInvoice(invoiceBody(), viewer.cookie)).status).toBe(403);
    expect((await putInvoice(invoice.id, invoiceBody(), viewer.cookie)).status).toBe(403);
    expect((await deleteInvoice(invoice.id, viewer.cookie)).status).toBe(403);
    expect((await setStatus(invoice.id, SEND, viewer.cookie)).status).toBe(403);
    expect((await creditNote(invoice.id, '2025-03-20', viewer.cookie)).status).toBe(403);

    expect((await getInvoice(invoice.id, other.cookie)).status).toBe(404);
    expect((await putInvoice(invoice.id, invoiceBody(), other.cookie)).status).toBe(404);
    expect((await deleteInvoice(invoice.id, other.cookie)).status).toBe(404);
    expect((await setStatus(invoice.id, SEND, other.cookie)).status).toBe(404);
    expect((await creditNote(invoice.id, '2025-03-20', other.cookie)).status).toBe(404);
  });
});

describe('sending a sales invoice', () => {
  it('numbers it, gives it a reference, freezes the parties and books a SALES entry', async () => {
    const number = await nextNumber();
    const invoice = await sent({ deliveryDate: '2025-03-07' });
    expect(invoice).toMatchObject({
      status: 'SENT',
      invoiceNumber: number,
      paymentReference: finnishReference(String(number)),
      iban: 'FI2112345600000785',
      bic: 'NDEAFIHH',
      buyer: {
        name: 'Asiakas Oy',
        businessId: '1234567-1',
        vatNumber: 'FI12345671',
        streetAddress: null,
        country: 'FI',
      },
      seller: {
        name: 'Myyjä Oy',
        businessId: SELLER_BUSINESS_ID,
        vatNumber: 'FI23456780',
        streetAddress: 'Test Address 1',
        postalCode: '00000',
        city: 'Testville',
        country: 'Finland',
      },
    });
    expect(isValidPaymentReference(invoice.paymentReference!)).toBe(true);
    expect(await nextNumber()).toBe(number + 1);

    const entry = (await getEntry(invoice.journalEntryId!)).body.data;
    expect(entry).toMatchObject({
      voucherType: 'SALES',
      date: '2025-03-10',
      accountId: receivablesAccountId,
      description: `Asiakas Oy ${number}`,
    });
    const sides = entry.lines.map((l: { accountId: string; type: string; amount: number }) => [
      l.accountId,
      l.type,
      l.amount,
    ]);
    expect(sides).toEqual(
      expect.arrayContaining([
        [salesAccountId, 'credit', 100],
        [vatPayableAccountId, 'credit', 25.5],
        [receivablesAccountId, 'debit', 125.5],
      ]),
    );
    expect(sides).toHaveLength(3);
  });

  it('keeps the details it was sent with when the customer changes', async () => {
    const customer = await createCustomer(companyId, { name: 'Vanha Nimi Oy' });
    const invoice = await sent({ customerId: customer.id });
    await prisma.customer.update({ where: { id: customer.id }, data: { name: 'Uusi Nimi Oy' } });
    const read = (await getInvoice(invoice.id)).body.data;
    expect(read.buyer.name).toBe('Vanha Nimi Oy');
    expect(read.customer.name).toBe('Uusi Nimi Oy');
  });

  it('locks a sent invoice against changes and deleting', async () => {
    const invoice = await sent();
    expect((await putInvoice(invoice.id, invoiceBody())).status).toBe(409);
    expect((await deleteInvoice(invoice.id)).status).toBe(409);
    expect((await setStatus(invoice.id, SEND)).status).toBe(409);
  });

  it('needs rows, a bank account in use and the receivables account', async () => {
    expect((await setStatus((await draft({ lines: [] })).id, SEND)).status).toBe(400);
    expect((await setStatus((await draft({ bankAccountId: null })).id, SEND)).status).toBe(400);

    const retired = await createBankAccount(companyId, 'NL91ABNA0417164300', null);
    await prisma.bankAccount.update({ where: { id: retired.id }, data: { isActive: false } });
    expect((await setStatus((await draft({ bankAccountId: retired.id })).id, SEND)).status).toBe(400);

    const invoice = await draft();
    await prisma.chartOfAccounts.update({
      where: { companyId },
      data: { tradeReceivablesAccountId: null },
    });
    try {
      expect((await setStatus(invoice.id, SEND)).status).toBe(400);
    } finally {
      await prisma.chartOfAccounts.update({
        where: { companyId },
        data: { tradeReceivablesAccountId: receivablesAccountId },
      });
    }
    expect((await getInvoice(invoice.id)).body.data.status).toBe('DRAFT');
  });

  it('is refused in a closed period, and the number is not used up', async () => {
    const number = await nextNumber();
    const invoice = await draft({ invoiceDate: '2025-02-15' });
    expect((await setStatus(invoice.id, SEND)).status).not.toBe(200);
    const read = (await getInvoice(invoice.id)).body.data;
    expect(read).toMatchObject({ status: 'DRAFT', invoiceNumber: null, journalEntryId: null });
    expect(await nextNumber()).toBe(number);
  });

  it('gives invoices sent at once numbers of their own, without gaps', async () => {
    const number = await nextNumber();
    const drafts = await Promise.all([1, 2, 3, 4, 5].map(() => draft()));
    const results = await Promise.all(drafts.map((d) => setStatus(d.id, SEND)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const numbers = results.map((r) => r.body.data.invoiceNumber as number).sort((a, b) => a - b);
    expect(numbers).toEqual([number, number + 1, number + 2, number + 3, number + 4]);
  });

  it('checks the buyer of a 0 % row at sending', async () => {
    const euRow = { quantity: 1, unitPrice: 200, vatRate: 0, vatReason: 'EU_SERVICES', accountId: salesAccountId };
    const toFinnish = await draft({ lines: [euRow] });
    const refused = await setStatus(toFinnish.id, SEND);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toMatch(/another EU country/);

    const toGerman = await sent({ customerId: germanCustomerId, lines: [euRow] });
    expect(toGerman).toMatchObject({ status: 'SENT', totalAmount: 200 });
    const entry = (await getEntry(toGerman.journalEntryId!)).body.data;
    expect(entry.lines).toHaveLength(2);
  });

  it("can't have its entry changed or deleted through the journal", async () => {
    const invoice = await sent();
    const entry = (await getEntry(invoice.journalEntryId!)).body.data;
    // Read on its own, the entry says whose it is.
    expect(entry).toMatchObject({ salesInvoiceId: invoice.id, purchaseInvoiceId: null });
    const put = await request(app)
      .put(`/api/journal-entries/${entry.id}`)
      .set('Cookie', cookie)
      .send({
        date: entry.date,
        description: 'Muutettu',
        accountId: entry.accountId,
        lines: [
          { accountId: salesAccountId, amount: 1, vatRate: 0, type: 'credit' },
          { accountId: receivablesAccountId, amount: 1, vatRate: 0, type: 'debit' },
        ],
      });
    expect(put.status).toBe(409);
    const del = await request(app).delete(`/api/journal-entries/${entry.id}`).set('Cookie', cookie);
    expect(del.status).toBe(409);
  });
});

describe('marking a sales invoice paid', () => {
  it('marks a sent invoice paid and takes the mark off again', async () => {
    const invoice = await sent();
    const paid = await setStatus(invoice.id, { status: 'PAID', paymentDate: '2025-03-20' });
    expect(paid.status).toBe(200);
    expect(paid.body.data).toMatchObject({ status: 'PAID', paymentDate: '2025-03-20' });
    expect(paid.body.data.paidAt).not.toBeNull();
    expect((await setStatus(invoice.id, { status: 'PAID', paymentDate: '2025-03-21' })).status).toBe(409);

    const unpaid = await setStatus(invoice.id, SEND);
    expect(unpaid.status).toBe(200);
    expect(unpaid.body.data).toMatchObject({
      status: 'SENT',
      paymentDate: null,
      paidAt: null,
      journalEntryId: invoice.journalEntryId,
      invoiceNumber: invoice.invoiceNumber,
    });
  });

  it('refuses a draft, and a payment without its date', async () => {
    const invoice = await draft();
    expect((await setStatus(invoice.id, { status: 'PAID', paymentDate: '2025-03-20' })).status).toBe(409);
    expect((await setStatus(invoice.id, { status: 'PAID' })).status).toBe(400);
    expect((await setStatus(invoice.id, { status: 'CREDITED' })).status).toBe(400);
  });
});

describe('credit notes', () => {
  it('is made from a sent invoice as a draft with its rows', async () => {
    const invoice = await sent({ buyerReference: 'PO-1' });
    const res = await creditNote(invoice.id);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      kind: 'CREDIT_NOTE',
      status: 'DRAFT',
      customerId,
      creditedInvoiceId: invoice.id,
      creditedInvoice: { id: invoice.id, invoiceNumber: invoice.invoiceNumber },
      invoiceNumber: null,
      invoiceDate: '2025-03-20',
      dueDate: '2025-03-20',
      paymentTermDays: 0,
      buyerReference: 'PO-1',
      totalAmount: 125.5,
    });
    expect(bodyLines(res.body.data)).toEqual(bodyLines(invoice));
    const read = (await getInvoice(invoice.id)).body.data;
    expect(read.creditNotes).toEqual([
      expect.objectContaining({ id: res.body.data.id, status: 'DRAFT', totalAmount: 125.5 }),
    ]);
    // A draft credit note credits nothing yet.
    expect(read.creditedTotal).toBe(0);
  });

  it('is not made from a draft or from a credit note', async () => {
    expect((await creditNote((await draft()).id)).status).toBe(409);
    const invoice = await sent();
    const note = (await creditNote(invoice.id)).body.data as Invoice;
    expect((await creditNote(note.id)).status).toBe(409);
    expect((await creditNote(invoice.id, '2025-13-01')).status).toBe(400);
  });

  it("stays with the invoice's customer", async () => {
    const invoice = await sent();
    const note = (await creditNote(invoice.id)).body.data as Invoice;
    const otherCustomer = await createCustomer(companyId, { name: 'Joku Muu Oy' });
    const body = { customerId: otherCustomer.id, invoiceDate: '2025-03-20', lines: bodyLines(note) };
    expect((await putInvoice(note.id, body)).status).toBe(400);
    expect((await putInvoice(note.id, { ...body, customerId })).status).toBe(200);
  });

  it('credits part of an invoice, booked the other way round', async () => {
    const invoice = await sent();
    const note = (await creditNote(invoice.id)).body.data as Invoice;
    // Credit one of the two hours.
    const edited = await putInvoice(note.id, {
      customerId,
      invoiceDate: '2025-03-20',
      lines: [{ ...bodyLines(note)[0], quantity: 1 }],
    });
    expect(edited.body.data.totalAmount).toBe(62.75);
    const number = await nextNumber();
    const res = await setStatus(note.id, SEND);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'SENT',
      invoiceNumber: number,
      // A credit note is not paid with a reference.
      paymentReference: null,
      buyer: expect.objectContaining({ name: 'Asiakas Oy' }),
    });

    const entry = (await getEntry(res.body.data.journalEntryId)).body.data;
    const sides = entry.lines.map((l: { accountId: string; type: string; amount: number }) => [
      l.accountId,
      l.type,
      l.amount,
    ]);
    expect(sides).toEqual(
      expect.arrayContaining([
        [salesAccountId, 'debit', 50],
        [vatReceivableAccountId, 'debit', 12.75],
        [receivablesAccountId, 'credit', 62.75],
      ]),
    );

    const original = (await getInvoice(invoice.id)).body.data;
    expect(original).toMatchObject({ status: 'SENT', creditedTotal: 62.75 });
    // A credit note is not paid, nor changed once sent.
    expect((await setStatus(note.id, { status: 'PAID', paymentDate: '2025-03-21' })).status).toBe(409);
    expect((await deleteInvoice(note.id)).status).toBe(409);
  });

  it('refuses to credit more than is left, and marks an invoice credited in full', async () => {
    const invoice = await sent();
    const paid = await setStatus(invoice.id, { status: 'PAID', paymentDate: '2025-03-15' });
    expect(paid.status).toBe(200);

    const first = (await creditNote(invoice.id)).body.data as Invoice;
    const second = (await creditNote(invoice.id)).body.data as Invoice;
    // The first credits 0,4 h of the two (25,10), leaving 1,6 h (100,40).
    await putInvoice(first.id, {
      customerId,
      invoiceDate: '2025-03-20',
      lines: [{ ...bodyLines(first)[0], quantity: 0.4 }],
    });
    expect((await setStatus(first.id, SEND)).status).toBe(200);

    // The second, still all of the invoice, is more than is left.
    expect((await setStatus(second.id, SEND)).status).toBe(400);
    expect((await getInvoice(second.id)).body.data.status).toBe('DRAFT');

    await putInvoice(second.id, {
      customerId,
      invoiceDate: '2025-03-20',
      lines: [{ ...bodyLines(second)[0], quantity: 1.6 }],
    });
    const rest = await setStatus(second.id, SEND);
    expect(rest.status).toBe(200);

    const original = (await getInvoice(invoice.id)).body.data;
    expect(original).toMatchObject({ status: 'CREDITED', creditedTotal: 125.5 });
    expect((await creditNote(invoice.id)).status).toBe(409);
    expect((await setStatus(invoice.id, SEND)).status).toBe(409);
  });

  it('refuses to send a draft credit note once the invoice is credited in full', async () => {
    const invoice = await sent();
    const first = (await creditNote(invoice.id)).body.data as Invoice;
    const second = (await creditNote(invoice.id)).body.data as Invoice;
    expect((await setStatus(first.id, SEND)).status).toBe(200);
    expect((await setStatus(second.id, SEND)).status).toBe(409);
  });
});

describe('the sales invoice list', () => {
  let own: TestContext;
  let ownCustomer: string;
  let ownOtherCustomer: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    own = await createTestContext('LEDGER');
    const account = await createAccount(own.company.id, 'Myynti');
    const receivables = await createAccount(own.company.id, 'Myyntisaamiset');
    const vatPayable = await createAccount(own.company.id, 'ALV-velka');
    await prisma.chartOfAccounts.update({
      where: { companyId: own.company.id },
      data: { tradeReceivablesAccountId: receivables.id, vatPayableAccountId: vatPayable.id },
    });
    const bank = await createBankAccount(own.company.id);
    await fiscalYearService.create(own.company.id, {
      startDate: parseDateOnly('2025-01-01'),
      endDate: parseDateOnly('2025-12-31'),
      granularity: 'MONTH',
    });
    ownCustomer = (await createCustomer(own.company.id, { name: 'Alfa Oy' })).id;
    ownOtherCustomer = (await createCustomer(own.company.id, { name: 'Beta Oy' })).id;
    const make = async (key: string, customer: string, invoiceDate: string, unitPrice: number, send: boolean) => {
      const res = await postInvoice(
        {
          customerId: customer,
          invoiceDate,
          bankAccountId: bank.id,
          lines: [{ quantity: 1, unitPrice, vatRate: 25.5, accountId: account.id }],
        },
        own.cookie,
      );
      ids[key] = res.body.data.id;
      if (send) expect((await setStatus(ids[key]!, SEND, own.cookie)).status).toBe(200);
    };
    await make('a', ownCustomer, '2025-03-01', 100, true); // 125,50, number 1000
    await make('b', ownOtherCustomer, '2025-04-01', 200, true); // 251,00, number 1001
    await make('c', ownCustomer, '2025-05-01', 300, false); // 376,50, draft
    const note = await creditNote(ids.a!, '2025-06-01', own.cookie);
    ids.n = note.body.data.id;
  });

  const keys = (res: request.Response) =>
    res.body.data.map((i: { id: string }) => Object.entries(ids).find(([, id]) => id === i.id)?.[0]);

  it('is newest first by default, with the paging in meta', async () => {
    const res = await listInvoices({}, own.cookie);
    expect(keys(res)).toEqual(['n', 'c', 'b', 'a']);
    expect(res.body.meta).toEqual({ total: 4, take: 100, skip: 0 });
    // A list row has its rows but not the credit notes.
    expect(res.body.data[0].lines).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ kind: 'CREDIT_NOTE', creditedInvoiceId: ids.a });
    expect(res.body.data[0].creditNotes).toBeUndefined();
    expect(res.body.data[0].creditedInvoice).toBeUndefined();
    const page = await listInvoices({ take: '2', skip: '1' }, own.cookie);
    expect(keys(page)).toEqual(['c', 'b']);
  });

  it('filters by status, kind, customer and dates', async () => {
    expect(keys(await listInvoices({ status: 'SENT' }, own.cookie))).toEqual(['b', 'a']);
    expect(keys(await listInvoices({ status: 'DRAFT' }, own.cookie))).toEqual(['n', 'c']);
    expect(keys(await listInvoices({ kind: 'CREDIT_NOTE' }, own.cookie))).toEqual(['n']);
    expect(keys(await listInvoices({ customerId: ownOtherCustomer }, own.cookie))).toEqual(['b']);
    expect(
      keys(await listInvoices({ invoiceDateFrom: '2025-04-01', invoiceDateTo: '2025-05-01' }, own.cookie)),
    ).toEqual(['c', 'b']);
    expect(keys(await listInvoices({ dueTo: '2025-03-31' }, own.cookie))).toEqual(['a']);
    expect((await listInvoices({ status: 'NOPE' }, own.cookie)).status).toBe(400);
  });

  it('searches by number, customer, reference and amount', async () => {
    expect(keys(await listInvoices({ search: '1001' }, own.cookie))).toEqual(['b']);
    expect(keys(await listInvoices({ search: 'beta' }, own.cookie))).toEqual(['b']);
    expect(keys(await listInvoices({ search: finnishReference('1000') }, own.cookie))).toEqual(['a']);
    expect(keys(await listInvoices({ search: '376,50' }, own.cookie))).toEqual(['c']);
  });

  it('sorts by a column, drafts last by number', async () => {
    // The credit note copies a's total; a tie goes to the one entered last.
    expect(keys(await listInvoices({ sort: 'totalAmount' }, own.cookie))).toEqual(['n', 'a', 'b', 'c']);
    expect(keys(await listInvoices({ sort: 'customer', order: 'desc' }, own.cookie))[0]).toBe('b');
    const byNumber = keys(await listInvoices({ sort: 'invoiceNumber', order: 'desc' }, own.cookie));
    expect(byNumber.slice(0, 2)).toEqual(['b', 'a']);
  });
});

describe('what sales invoice rows hold on to', () => {
  it("keeps an account and a cost center used on a row from being deleted", async () => {
    const account = await createAccount(companyId, 'Erikoismyynti');
    const costCenter = await createCostCenter(companyId, `S${Date.now() % 100000}`);
    await draft({
      lines: [{ quantity: 1, unitPrice: 10, vatRate: 25.5, accountId: account.id, costCenterId: costCenter.id }],
    });
    expect((await request(app).delete(`/api/accounts/${account.id}`).set('Cookie', cookie)).status).toBe(409);
    expect(
      (await request(app).delete(`/api/cost-centers/${costCenter.id}`).set('Cookie', cookie)).status,
    ).toBe(409);
  });

  it('keeps a customer with invoices', async () => {
    const customer = await createCustomer(companyId, { name: 'Pysyvä Oy' });
    await draft({ customerId: customer.id });
    expect(
      (await request(app).delete(`/api/customers/${customer.id}`).set('Cookie', cookie)).status,
    ).toBe(409);
  });
});
