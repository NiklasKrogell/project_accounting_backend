import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { parseDateOnly } from '../../src/lib/dateOnly';
import { addMember, createAccount, createTestContext } from './helpers';

const app = createApp();

let cookie: string;
let companyId: string;
let userId: string;

beforeAll(async () => {
  const ctx = await createTestContext('LEDGER');
  cookie = ctx.cookie;
  companyId = ctx.company.id;
  userId = ctx.user.id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

const create = (body: Record<string, unknown>, as = cookie) =>
  request(app).post('/api/customers').set('Cookie', as).send(body);
const update = (id: string, body: Record<string, unknown>, as = cookie) =>
  request(app).put(`/api/customers/${id}`).set('Cookie', as).send(body);
const get = (id: string, as = cookie) => request(app).get(`/api/customers/${id}`).set('Cookie', as);
const list = (query: Record<string, string> = {}, as = cookie) =>
  request(app).get('/api/customers').query(query).set('Cookie', as);
const remove = (id: string, as = cookie) =>
  request(app).delete(`/api/customers/${id}`).set('Cookie', as);

describe('customers', () => {
  it('creates, reads and replaces a customer', async () => {
    const created = await create({
      name: ' Rakennus Oy ',
      businessId: '1234567 1',
      vatNumber: 'fi 1234 5671',
      email: 'laskut@rakennus.fi',
      streetAddress: 'Työmaantie 1',
      postalCode: '00100',
      city: 'Helsinki',
      eInvoiceAddress: '0037 12345671',
      eInvoiceOperator: 'e204503',
      paymentTermDays: 30,
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: 'Rakennus Oy',
      businessId: '1234567-1',
      vatNumber: 'FI12345671',
      country: 'FI',
      eInvoiceAddress: '003712345671',
      eInvoiceOperator: 'E204503',
      paymentTermDays: 30,
      phone: null,
    });
    const { id } = created.body.data;

    const read = await get(id);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ id, name: 'Rakennus Oy', invoiceCount: 0 });

    // A full replace: what is left out is cleared.
    const replaced = await update(id, { name: 'Rakennus Oyj', country: 'FI' });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data).toMatchObject({
      name: 'Rakennus Oyj',
      businessId: null,
      vatNumber: null,
      eInvoiceAddress: null,
      paymentTermDays: null,
    });
  });

  it("checks a Finnish business ID and its VAT number, and not another country's", async () => {
    expect((await create({ name: 'A', businessId: '1234567-2' })).status).toBe(400);
    expect(
      (await create({ name: 'B', businessId: '1234567-1', vatNumber: 'FI76543210' })).status,
    ).toBe(400);
    const german = await create({
      name: 'GmbH',
      country: 'de',
      businessId: 'HRB 12345',
      vatNumber: 'DE123456789',
    });
    expect(german.status).toBe(201);
    expect(german.body.data).toMatchObject({ country: 'DE', businessId: 'HRB 12345' });
    expect((await create({ name: 'C', country: 'Suomi' })).status).toBe(400);
    expect((await create({ name: 'D', paymentTermDays: 400 })).status).toBe(400);
  });

  it('refuses a business ID already used in the company, but not in another', async () => {
    const own = await createTestContext('LEDGER');
    const body = { name: 'Tupla Oy', businessId: '2345678-0' };
    expect((await create(body, own.cookie)).status).toBe(201);
    expect((await create(body, own.cookie)).status).toBe(409);
    const other = await createTestContext('LEDGER');
    expect((await create(body, other.cookie)).status).toBe(201);
  });

  it('lists by name, searches the contact details and pages', async () => {
    const own = await createTestContext('LEDGER');
    for (const [name, city] of [
      ['Cesar Oy', 'Turku'],
      ['Aalto Oy', 'Espoo'],
      ['Berg Ab', 'Turku'],
    ]) {
      await create({ name, city }, own.cookie);
    }
    const all = await list({}, own.cookie);
    expect(all.body.data.map((c: { name: string }) => c.name)).toEqual([
      'Aalto Oy',
      'Berg Ab',
      'Cesar Oy',
    ]);
    expect(all.body.meta).toEqual({ total: 3, take: null, skip: 0 });

    const turku = await list({ search: 'turku' }, own.cookie);
    expect(turku.body.data.map((c: { name: string }) => c.name)).toEqual(['Berg Ab', 'Cesar Oy']);

    const page = await list({ take: '1', skip: '1' }, own.cookie);
    expect(page.body.data.map((c: { name: string }) => c.name)).toEqual(['Berg Ab']);
    expect(page.body.meta).toEqual({ total: 3, take: 1, skip: 1 });
  });

  it('deletes a customer without invoices, and refuses one with', async () => {
    const free = await create({ name: 'Poistettava' });
    expect((await remove(free.body.data.id)).status).toBe(204);
    expect((await get(free.body.data.id)).status).toBe(404);

    const used = await create({ name: 'Laskutettu' });
    const account = await createAccount(companyId, 'Myynti');
    await prisma.salesInvoice.create({
      data: {
        companyId,
        customerId: used.body.data.id,
        createdById: userId,
        invoiceDate: parseDateOnly('2025-03-01'),
        dueDate: parseDateOnly('2025-03-15'),
        paymentTermDays: 14,
        penaltyInterestRate: 11.5,
        totalAmount: 10,
        lines: {
          create: [
            { companyId, position: 0, quantity: 1, unitPrice: 10, vatRate: 0, vatReason: 'EXEMPT', accountId: account.id, amount: 10, vatAmount: 0 },
          ],
        },
      },
    });
    expect((await get(used.body.data.id)).body.data.invoiceCount).toBe(1);
    expect((await remove(used.body.data.id)).status).toBe(409);
  });

  it("lets a VIEWER read but not write, and hides another company's customers", async () => {
    const created = await create({ name: 'Näkyvä Oy' });
    const { id } = created.body.data;
    const viewer = await addMember(companyId, 'VIEWER');
    expect((await get(id, viewer.cookie)).status).toBe(200);
    expect((await create({ name: 'Kielletty' }, viewer.cookie)).status).toBe(403);
    expect((await update(id, { name: 'Kielletty' }, viewer.cookie)).status).toBe(403);
    expect((await remove(id, viewer.cookie)).status).toBe(403);

    const other = await createTestContext('ADMIN');
    expect((await get(id, other.cookie)).status).toBe(404);
    expect((await update(id, { name: 'Kaapattu' }, other.cookie)).status).toBe(404);
    expect((await remove(id, other.cookie)).status).toBe(404);
  });
});
