import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { DOMParser } from '@xmldom/xmldom';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { parseDateOnly } from '../../src/lib/dateOnly';
import { companyKeyPrefix } from '../../src/lib/storageKey';
import { accountingPeriodService } from '../../src/services/accounting/accounting-period.service';
import { fiscalYearService } from '../../src/services/accounting/fiscal-year.service';
import { journalEntryService } from '../../src/services/accounting/journal-entry.service';
import { createTestContext } from './helpers';
import { listObjectKeys, resetTestBucket } from './testStorage';

// Making and keeping the digital statement. No SBR taxonomy is mapped yet, so
// a made-up mapping stands in for fiscal years from 2026 on; the renderer
// itself is tested in tests/unit/ixbrl.test.ts.
vi.mock('../../src/lib/statements/ixbrl/taxonomy', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/lib/statements/ixbrl/taxonomy')>();
  const fake = {
    schemaVersion: 'test_gaap_ind_2025-12-31',
    entryPoint: 'http://example.com/taxonomy/entry.xsd',
    entityScheme: 'http://example.com/business-id',
    namespaces: { ex: 'http://example.com/taxonomy' },
    appliesFrom: '2026-01-01',
    amounts: { REVENUE: { concept: 'ex:Revenue', periodType: 'duration', balance: 'credit' } },
    texts: {},
    numbers: {},
    confirmation: {},
  } as const;
  return {
    ...original,
    taxonomyFor: (periodStart: string) => original.taxonomyFor(periodStart, [fake as never]),
  };
});

const app = createApp();
const api = '/api/financial-statements';

let cookie: string;
let companyId: string;
let statementId: string;

const objects = () => listObjectKeys(companyKeyPrefix(companyId));
const get = () => request(app).get(`${api}/${statementId}`).set('Cookie', cookie);
const confirm = (confirmedOn: string) =>
  request(app)
    .put(`${api}/${statementId}/confirmation`)
    .set('Cookie', cookie)
    .send({ confirmedOn, profitDecision: 'Voitto siirretään voittovaroihin.' });
const generate = () => request(app).post(`${api}/${statementId}/ixbrl`).set('Cookie', cookie);
const download = (fileId: string) =>
  request(app)
    .get(`/api/files/${fileId}/content`)
    .set('Cookie', cookie)
    .buffer(true)
    .parse((response, callback) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });

beforeAll(async () => {
  await resetTestBucket();
});

// A final 2026 statement of an oy whose first fiscal year it is.
beforeEach(async () => {
  const ctx = await createTestContext('ACCOUNTANT');
  cookie = ctx.cookie;
  companyId = ctx.company.id;
  await prisma.company.update({ where: { id: companyId }, data: { legalForm: 'OY', domicile: 'Helsinki' } });
  await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', cookie);
  const ids = Object.fromEntries(
    (await prisma.account.findMany({ where: { companyId } })).map((a) => [a.number, a.id]),
  );
  const fy = await fiscalYearService.create(companyId, {
    startDate: parseDateOnly('2026-01-01'),
    endDate: parseDateOnly('2026-12-31'),
    granularity: 'QUARTER',
  });
  await journalEntryService.create(companyId, ctx.user.id, {
    voucherType: 'SALES',
    date: parseDateOnly('2026-03-01'),
    description: 'Myynti',
    accountId: ids['1910']!,
    lines: [
      { accountId: ids['1910']!, amount: 1234.5, description: '', type: 'debit', vatRate: 0 },
      { accountId: ids['3000']!, amount: 1234.5, description: '', type: 'credit', vatRate: 0 },
    ],
  });
  statementId = (await request(app).post(api).set('Cookie', cookie).send({ fiscalYearId: fy.id })).body.data.id;
  await request(app)
    .put(`${api}/${statementId}`)
    .set('Cookie', cookie)
    .send({
      sizeClass: 'MICRO',
      abridgedBalanceSheet: false,
      grossResult: false,
      firstFiscalYear: true,
      notes: { ACCOUNTING_PRINCIPLES: 'PMA', GUARANTEES_AND_COMMITMENTS: 'Ei.', PROFIT_PROPOSAL: 'Ei osinkoa.' },
      signingPlace: 'Helsinki',
      signingDate: '2027-03-01',
      audited: false,
      auditorNote: null,
      auditorReport: null,
      signatories: [{ name: 'Maija', role: 'BOARD_CHAIR' }],
    });
  for (const period of await prisma.accountingPeriod.findMany({ where: { fiscalYearId: fy.id } })) {
    await accountingPeriodService.closePeriod(companyId, period.id);
  }
  await fiscalYearService.close(companyId, fy.id);
  expect((await request(app).post(`${api}/${statementId}/finalize`).set('Cookie', cookie)).status).toBe(200);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('the digital financial statement', () => {
  it('is made from the confirmed statement and stored as XHTML', async () => {
    expect((await get()).body.data.digitalStatementAvailable).toBe(true);
    await confirm('2027-04-20');
    const res = await generate();
    expect(res.status).toBe(200);
    const file = res.body.data.ixbrlFile;
    expect(file).toEqual({ id: expect.any(String), name: expect.stringMatching(/^Tilinpäätös .*\.xhtml$/), size: expect.any(Number) });

    const content = await download(file.id);
    expect(content.headers['content-type']).toBe('application/xhtml+xml');
    const xml = (content.body as Buffer).toString('utf8');
    const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml');
    const [revenue] = Array.from(doc.getElementsByTagNameNS('http://www.xbrl.org/2013/inlineXBRL', 'nonFraction'));
    expect(revenue!.getAttribute('name')).toBe('ex:Revenue');
    expect(revenue!.textContent).toBe('1 234,50');
    expect(xml).toContain('20.4.2027');
  });

  it('replaces the earlier one when made again', async () => {
    await confirm('2027-04-20');
    const first = (await generate()).body.data.ixbrlFile.id;
    const second = (await generate()).body.data.ixbrlFile.id;
    expect(second).not.toBe(first);
    expect(await prisma.storedFile.count({ where: { id: first } })).toBe(0);
    expect(await objects()).toHaveLength(2); // the PDF and the new one
  });

  it('goes when the confirmation changes, since it carries the confirmation', async () => {
    await confirm('2027-04-20');
    const fileId = (await generate()).body.data.ixbrlFile.id;
    const res = await confirm('2027-05-02');
    expect(res.body.data).toMatchObject({ confirmedOn: '2027-05-02', ixbrlFile: null });
    expect(await prisma.storedFile.count({ where: { id: fileId } })).toBe(0);
    expect(await objects()).toHaveLength(1);
  });

  it('belongs to the statement: the files API leaves it alone, unfinalizing removes it', async () => {
    await confirm('2027-04-20');
    const fileId = (await generate()).body.data.ixbrlFile.id;
    expect((await request(app).delete(`/api/files/${fileId}`).set('Cookie', cookie)).status).toBe(409);
    const res = await request(app).post(`${api}/${statementId}/unfinalize`).set('Cookie', cookie);
    expect(res.body.data).toMatchObject({ status: 'DRAFT', ixbrlFile: null, pdfFile: null });
    expect(await objects()).toEqual([]);
  });
});
