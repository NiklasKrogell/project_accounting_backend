import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { parseDateOnly } from '../../src/lib/dateOnly';
import { DEFAULT_SALES_SETTINGS } from '../../src/services/sales/sales-settings.service';
import {
  addMember,
  createAccount,
  createBankAccount,
  createCustomer,
  createTestContext,
} from './helpers';

const app = createApp();

let cookie: string;
let companyId: string;

beforeAll(async () => {
  const ctx = await createTestContext('ACCOUNTANT');
  cookie = ctx.cookie;
  companyId = ctx.company.id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

const read = (as = cookie) => request(app).get('/api/settings/sales').set('Cookie', as);
const patch = (body: Record<string, unknown>, as = cookie) =>
  request(app).patch('/api/settings/sales').set('Cookie', as).send(body);

describe('sales settings', () => {
  it('are the defaults until saved', async () => {
    const fresh = await createTestContext('VIEWER');
    const res = await read(fresh.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(DEFAULT_SALES_SETTINGS);
  });

  it('change partially, and refuse unknown keys and values out of range', async () => {
    const res = await patch({ defaultPaymentTermDays: 21, penaltyInterestRate: 10.004 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ defaultPaymentTermDays: 21, penaltyInterestRate: 10 });
    expect((await read()).body.data).toMatchObject({
      defaultPaymentTermDays: 21,
      nextInvoiceNumber: DEFAULT_SALES_SETTINGS.nextInvoiceNumber,
    });

    expect((await patch({ paymentTerm: 14 })).status).toBe(400);
    expect((await patch({ defaultPaymentTermDays: -1 })).status).toBe(400);
    expect((await patch({ penaltyInterestRate: 101 })).status).toBe(400);
    // A reference number needs three digits before its check digit.
    expect((await patch({ nextInvoiceNumber: 99 })).status).toBe(400);
  });

  it("take the company's own bank account in use as the default", async () => {
    const bankAccount = await createBankAccount(companyId, 'FI2112345600000785');
    const set = await patch({ defaultBankAccountId: bankAccount.id });
    expect(set.status).toBe(200);
    expect(set.body.data.defaultBankAccountId).toBe(bankAccount.id);
    expect((await patch({ defaultBankAccountId: null })).body.data.defaultBankAccountId).toBeNull();

    await prisma.bankAccount.update({ where: { id: bankAccount.id }, data: { isActive: false } });
    expect((await patch({ defaultBankAccountId: bankAccount.id })).status).toBe(400);

    const other = await createTestContext('ADMIN');
    const foreign = await createBankAccount(other.company.id, 'DE89370400440532013000');
    expect((await patch({ defaultBankAccountId: foreign.id })).status).toBe(400);
  });

  it('move the number series on, but never back over a number already used', async () => {
    const own = await createTestContext('ACCOUNTANT');
    expect((await patch({ nextInvoiceNumber: 5000 }, own.cookie)).body.data.nextInvoiceNumber).toBe(
      5000,
    );
    // An invoice already sent with number 5000.
    const customer = await createCustomer(own.company.id);
    const account = await createAccount(own.company.id, 'Myynti');
    const entryAccount = await createAccount(own.company.id, 'Myyntisaamiset');
    const entry = await prisma.journalEntry.create({
      data: {
        companyId: own.company.id,
        voucherType: 'SALES',
        voucherNumber: 1,
        date: parseDateOnly('2025-03-01'),
        description: 'Lasku',
        accountId: entryAccount.id,
        createdById: own.user.id,
      },
    });
    await prisma.salesInvoice.create({
      data: {
        companyId: own.company.id,
        customerId: customer.id,
        createdById: own.user.id,
        status: 'SENT',
        invoiceNumber: 5000,
        journalEntryId: entry.id,
        invoiceDate: parseDateOnly('2025-03-01'),
        dueDate: parseDateOnly('2025-03-15'),
        paymentTermDays: 14,
        penaltyInterestRate: 11.5,
        totalAmount: 10,
        lines: {
          create: [
            { companyId: own.company.id, position: 0, quantity: 1, unitPrice: 10, vatRate: 0, vatReason: 'EXEMPT', accountId: account.id, amount: 10, vatAmount: 0 },
          ],
        },
      },
    });
    expect((await patch({ nextInvoiceNumber: 5000 }, own.cookie)).status).toBe(400);
    expect((await patch({ nextInvoiceNumber: 4000 }, own.cookie)).status).toBe(400);
    expect((await patch({ nextInvoiceNumber: 5001 }, own.cookie)).status).toBe(200);
  });

  it('are read by everyone and changed by ACCOUNTANT and up', async () => {
    const ledger = await addMember(companyId, 'LEDGER');
    expect((await read(ledger.cookie)).status).toBe(200);
    expect((await patch({ defaultPaymentTermDays: 7 }, ledger.cookie)).status).toBe(403);
  });
});
