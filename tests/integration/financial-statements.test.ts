import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { parseDateOnly } from '../../src/lib/dateOnly';
import { objectStorage } from '../../src/lib/objectStorage';
import { companyKeyPrefix } from '../../src/lib/storageKey';
import { accountingPeriodService } from '../../src/services/accounting/accounting-period.service';
import { fiscalYearService } from '../../src/services/accounting/fiscal-year.service';
import { journalEntryService } from '../../src/services/accounting/journal-entry.service';
import { addMember, createTestContext } from './helpers';
import { listObjectKeys, resetTestBucket } from './testStorage';

const app = createApp();

// An oy on the default chart of accounts with fiscal years 2025 and 2026:
//   2025-02-01  bank +2500 / share capital 2500
//   2025-05-01  bank +1000 / sales 1000            (result of 2025: 1000)
//   2026-03-01  bank +3000 / sales 3000
//   2026-04-01  wages 1200 / bank -1200            (result of 2026: 1800)
let cookie: string;
let companyId: string;
let userId: string;
let fy2025: string;
let fy2026: string;
let ids: Record<string, string>;

const line = (accountId: string, amount: number, type: 'debit' | 'credit') => ({
  accountId,
  amount,
  description: '',
  type,
  vatRate: 0,
});

async function post(date: string, lines: ReturnType<typeof line>[]) {
  await journalEntryService.create(companyId, userId, {
    voucherType: 'MEMOVOUCHER',
    date: parseDateOnly(date),
    description: 'Testikirjaus',
    accountId: ids['1910']!,
    lines,
  });
}

async function setUpCompany(role: 'ACCOUNTANT' | 'ADMIN' = 'ACCOUNTANT') {
  const ctx = await createTestContext(role);
  cookie = ctx.cookie;
  companyId = ctx.company.id;
  userId = ctx.user.id;
  await prisma.company.update({
    where: { id: companyId },
    data: { legalForm: 'OY', domicile: 'Helsinki' },
  });
  expect((await request(app).post('/api/chart-of-accounts/initialize').set('Cookie', cookie)).status).toBe(201);
  const accounts = await prisma.account.findMany({ where: { companyId } });
  ids = Object.fromEntries(accounts.map((a) => [a.number, a.id]));
  const years: string[] = [];
  for (const year of [2025, 2026]) {
    const fy = await fiscalYearService.create(companyId, {
      startDate: parseDateOnly(`${year}-01-01`),
      endDate: parseDateOnly(`${year}-12-31`),
      granularity: 'QUARTER',
    });
    years.push(fy.id);
  }
  [fy2025, fy2026] = years as [string, string];
  await post('2025-02-01', [line(ids['1910']!, 2500, 'debit'), line(ids['2000']!, 2500, 'credit')]);
  await post('2025-05-01', [line(ids['1910']!, 1000, 'debit'), line(ids['3000']!, 1000, 'credit')]);
  await post('2026-03-01', [line(ids['1910']!, 3000, 'debit'), line(ids['3000']!, 3000, 'credit')]);
  await post('2026-04-01', [line(ids['5000']!, 1200, 'debit'), line(ids['1910']!, 1200, 'credit')]);
}

const api = '/api/financial-statements';
const create = (fiscalYearId: string, as = cookie) =>
  request(app).post(api).set('Cookie', as).send({ fiscalYearId });
const get = (id: string, as = cookie) => request(app).get(`${api}/${id}`).set('Cookie', as);
const getDocument = (id: string, as = cookie) =>
  request(app).get(`${api}/${id}/document`).set('Cookie', as);
const put = (id: string, body: Record<string, unknown>, as = cookie) =>
  request(app).put(`${api}/${id}`).set('Cookie', as).send(body);
const remove = (id: string, as = cookie) => request(app).delete(`${api}/${id}`).set('Cookie', as);

// A full PUT body: everything a draft holds.
const body = (overrides: Record<string, unknown> = {}) => ({
  sizeClass: 'MICRO',
  abridgedBalanceSheet: false,
  grossResult: false,
  firstFiscalYear: false,
  notes: {
    ACCOUNTING_PRINCIPLES: 'Mikroyrityssäännökset.',
    GUARANTEES_AND_COMMITMENTS: 'Ei vakuuksia.',
    PROFIT_PROPOSAL: 'Ei osinkoa.',
  },
  signingPlace: 'Helsinki',
  signingDate: '2027-03-01',
  audited: false,
  auditorNote: null,
  auditorReport: null,
  signatories: [
    { name: 'Maija Meikäläinen', role: 'BOARD_CHAIR' },
    { name: 'Matti Meikäläinen', role: 'CEO' },
  ],
  ...overrides,
});

const codes = (problems: { code: string }[]) => problems.map((p) => p.code);

beforeAll(async () => {
  await resetTestBucket();
});

beforeEach(async () => {
  await setUpCompany();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('financial statement drafts', () => {
  it('lists the fiscal years, newest first, with their statements', async () => {
    const res = await request(app).get(api).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      {
        fiscalYear: { id: fy2026, startDate: '2026-01-01', endDate: '2026-12-31', status: 'OPEN' },
        statement: null,
      },
      {
        fiscalYear: { id: fy2025, startDate: '2025-01-01', endDate: '2025-12-31', status: 'OPEN' },
        statement: null,
      },
    ]);

    const created = await create(fy2026);
    const listed = await request(app).get(api).set('Cookie', cookie);
    expect(listed.body.data[0].statement).toEqual({
      id: created.body.data.id,
      status: 'DRAFT',
      finalizedAt: null,
    });
  });

  it('creates a draft with defaults, comparing with the previous fiscal year', async () => {
    const res = await create(fy2026);
    expect(res.status).toBe(201);
    const statement = res.body.data;
    expect(statement).toMatchObject({
      status: 'DRAFT',
      fiscalYear: { id: fy2026, startDate: '2026-01-01', endDate: '2026-12-31', status: 'OPEN' },
      comparisonFiscalYear: { id: fy2025, startDate: '2025-01-01', endDate: '2025-12-31' },
      sizeClass: 'MICRO',
      abridgedBalanceSheet: false,
      grossResult: false,
      firstFiscalYear: false,
      signingPlace: 'Helsinki',
      signingDate: null,
      signatories: [],
      audited: false,
      finalizedAt: null,
      confirmedOn: null,
      profitDecision: null,
      pdfFile: null,
      ixbrlFile: null,
    });
    expect(Object.keys(statement.notes).sort()).toEqual([
      'ACCOUNTING_PRINCIPLES',
      'GUARANTEES_AND_COMMITMENTS',
      'PROFIT_PROPOSAL',
    ]);
    // What stands between the draft and finalizing it.
    expect(codes(statement.problems)).toEqual(['FISCAL_YEAR_OPEN', 'NO_SIGNATORIES']);
    // The notes the UI offers, and which of them this size class needs.
    expect(statement.noteDefinitions[0]).toEqual({
      key: 'ACCOUNTING_PRINCIPLES',
      title: 'Tilinpäätöksen laatimisperiaatteet',
      kind: 'text',
      required: true,
    });
    expect(statement.noteDefinitions.find((n: { key: string }) => n.key === 'AVERAGE_PERSONNEL')).toEqual({
      key: 'AVERAGE_PERSONNEL',
      title: 'Henkilöstö',
      kind: 'number',
      required: false,
    });
  });

  it('starts the first fiscal year without comparison figures', async () => {
    const res = await create(fy2025);
    expect(res.body.data.firstFiscalYear).toBe(true);
    expect(res.body.data.comparisonFiscalYear).toBeNull();
    const doc = await getDocument(res.body.data.id);
    expect(doc.body.data.comparisonPeriod).toBeNull();
  });

  it('refuses a second statement for the same fiscal year', async () => {
    expect((await create(fy2026)).status).toBe(201);
    expect((await create(fy2026)).status).toBe(409);
  });

  it('is only for an oy, and needs the fiscal year to be the company\'s', async () => {
    await prisma.company.update({ where: { id: companyId }, data: { legalForm: 'TMI' } });
    expect((await create(fy2026)).status).toBe(400);
    await prisma.company.update({ where: { id: companyId }, data: { legalForm: 'OY' } });

    const other = await createTestContext('ACCOUNTANT');
    expect((await create(fy2026, other.cookie)).status).toBe(404);
    expect((await create('not-a-uuid')).status).toBe(400);
  });

  it('builds the document from the ledger', async () => {
    const id = (await create(fy2026)).body.data.id;
    const res = await getDocument(id);
    expect(res.status).toBe(200);
    const doc = res.body.data;
    expect(doc.company).toMatchObject({ name: expect.any(String), domicile: 'Helsinki', legalFormLabel: 'Osakeyhtiö' });
    expect(doc.period).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(doc.comparisonPeriod).toEqual({ start: '2025-01-01', end: '2025-12-31' });
    const profit = doc.incomeStatement.find((r: { key: string }) => r.key === 'PROFIT_FOR_THE_FINANCIAL_YEAR');
    expect(profit).toMatchObject({ cents: 180000, comparisonCents: 100000 });
    const total = doc.balanceSheet.find((r: { key: string }) => r.key === 'ASSETS_TOTAL');
    expect(total).toMatchObject({ cents: 530000, comparisonCents: 350000 });
    expect(doc.voucherTypes).toEqual([{ code: 'MEMOVOUCHER', label: 'Muistiotositteet' }]);
    expect(doc.notes.map((n: { key: string }) => n.key)).toEqual([
      'ACCOUNTING_PRINCIPLES',
      'GUARANTEES_AND_COMMITMENTS',
      'DISTRIBUTABLE_EQUITY',
      'PROFIT_PROPOSAL',
    ]);
  });

  it('replaces a draft with PUT and reports what is still missing', async () => {
    const id = (await create(fy2026)).body.data.id;
    const res = await put(id, body({ sizeClass: 'SMALL', abridgedBalanceSheet: true }));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      sizeClass: 'SMALL',
      abridgedBalanceSheet: true,
      signingDate: '2027-03-01',
      signatories: [
        { name: 'Maija Meikäläinen', role: 'BOARD_CHAIR' },
        { name: 'Matti Meikäläinen', role: 'CEO' },
      ],
    });
    expect(res.body.data.problems).toEqual([
      { code: 'FISCAL_YEAR_OPEN' },
      { code: 'MISSING_NOTES', notes: ['AVERAGE_PERSONNEL'] },
    ]);
    expect((await get(id)).body.data).toEqual(res.body.data);

    const fixed = await put(id, body({ sizeClass: 'SMALL', notes: { ...body().notes, AVERAGE_PERSONNEL: 1 } }));
    expect(codes(fixed.body.data.problems)).toEqual(['FISCAL_YEAR_OPEN']);
  });

  it('needs a board member among the signatories', async () => {
    const id = (await create(fy2026)).body.data.id;
    const res = await put(id, body({ signatories: [{ name: 'Matti', role: 'CEO' }] }));
    expect(codes(res.body.data.problems)).toContain('NO_SIGNATORIES');
  });

  it('rejects an invalid draft with 400', async () => {
    const id = (await create(fy2026)).body.data.id;
    expect((await put(id, body({ notes: { NO_SUCH_NOTE: 'x' } }))).status).toBe(400);
    expect((await put(id, body({ notes: { EQUITY_CHANGES: 'x' } }))).status).toBe(400);
    expect((await put(id, body({ sizeClass: 'LARGE' }))).status).toBe(400);
    expect((await put(id, body({ signatories: [{ name: ' ', role: 'CEO' }] }))).status).toBe(400);
    const { signatories: _omitted, ...partial } = body();
    expect((await put(id, partial)).status).toBe(400);
  });

  it('reports unclassified accounts and the difference they make', async () => {
    const chart = await prisma.chartOfAccounts.findUniqueOrThrow({ where: { companyId } });
    const loose = await prisma.account.create({
      data: { companyId, chartOfAccountsId: chart.id, number: '9999', name: 'Ryhmätön' },
    });
    await post('2026-05-01', [line(loose.id, 50, 'debit'), line(ids['1910']!, 50, 'credit')]);
    const res = await create(fy2026);
    expect(res.body.data.problems).toEqual(
      expect.arrayContaining([
        { code: 'UNCLASSIFIED_ACCOUNTS', accounts: ['9999 Ryhmätön'] },
        { code: 'BALANCE_SHEET_DIFFERENCE', cents: -5000 },
      ]),
    );
  });

  it('reports postings that no item of the layout explains', async () => {
    const chart = await prisma.chartOfAccounts.findUniqueOrThrow({ where: { companyId } });
    const group = await prisma.accountGroup.create({
      data: { companyId, chartOfAccountsId: chart.id, name: 'Ostot ilman alakohtaa', mainClass: 'MATERIALS_AND_SERVICES' },
    });
    const account = await prisma.account.create({
      data: { companyId, chartOfAccountsId: chart.id, number: '4999', name: 'Sekalaiset ostot', accountGroupId: group.id },
    });
    await post('2026-06-01', [line(account.id, 100, 'debit'), line(ids['1910']!, 100, 'credit')]);
    const res = await create(fy2026);
    expect(res.body.data.problems).toContainEqual({ code: 'UNALLOCATED', items: ['MATERIALS_AND_SERVICES'] });
  });

  it('reports a missing domicile and a missing comparison year', async () => {
    await prisma.company.update({ where: { id: companyId }, data: { domicile: null } });
    const id = (await create(fy2026)).body.data.id;
    const res = await put(id, body());
    expect(codes(res.body.data.problems)).toContain('DOMICILE_MISSING');

    const first = (await create(fy2025)).body.data.id;
    const notFirst = await put(first, body({ firstFiscalYear: false }));
    expect(codes(notFirst.body.data.problems)).toContain('NO_COMPARISON_YEAR');
  });

  it('copies the signatories and the text notes from the previous year\'s statement', async () => {
    const earlier = (await create(fy2025)).body.data.id;
    await put(earlier, body({ firstFiscalYear: true, notes: { ...body().notes, EXCEPTIONAL_ITEMS: 'Myyntivoitto.' } }));
    const later = (await create(fy2026)).body.data;
    expect(later.signatories).toEqual(body().signatories);
    expect(later.notes).toEqual({ ...body().notes, EXCEPTIONAL_ITEMS: 'Myyntivoitto.' });
  });

  it('deletes a draft', async () => {
    const id = (await create(fy2026)).body.data.id;
    expect((await remove(id)).status).toBe(204);
    expect((await get(id)).status).toBe(404);
    expect((await create(fy2026)).status).toBe(201);
  });

  it('lets every member read, but only an accountant change', async () => {
    const id = (await create(fy2026)).body.data.id;
    for (const role of ['VIEWER', 'LEDGER'] as const) {
      const member = await addMember(companyId, role);
      expect((await get(id, member.cookie)).status).toBe(200);
      expect((await getDocument(id, member.cookie)).status).toBe(200);
      expect((await request(app).get(api).set('Cookie', member.cookie)).status).toBe(200);
      expect((await create(fy2025, member.cookie)).status).toBe(403);
      expect((await put(id, body(), member.cookie)).status).toBe(403);
      expect((await remove(id, member.cookie)).status).toBe(403);
    }
  });

  it("never shows or changes another company's statement", async () => {
    const id = (await create(fy2026)).body.data.id;
    const other = await createTestContext('ADMIN');
    expect((await get(id, other.cookie)).status).toBe(404);
    expect((await getDocument(id, other.cookie)).status).toBe(404);
    expect((await put(id, body(), other.cookie)).status).toBe(404);
    expect((await remove(id, other.cookie)).status).toBe(404);
    expect((await get('not-a-uuid')).status).toBe(400);
    expect((await get(id)).status).toBe(200);
  });

  it('deletes a draft together with its fiscal year', async () => {
    // Nothing is booked in 2027, so the year can be deleted while open.
    const fy2027 = await fiscalYearService.create(companyId, {
      startDate: parseDateOnly('2027-01-01'),
      endDate: parseDateOnly('2027-12-31'),
      granularity: 'QUARTER',
    });
    const id = (await create(fy2027.id)).body.data.id;
    await fiscalYearService.remove(companyId, fy2027.id);
    expect((await get(id)).status).toBe(404);
  });
});

// Closes every period of the year and then the year itself.
async function closeYear(fiscalYearId: string) {
  const periods = await prisma.accountingPeriod.findMany({ where: { fiscalYearId } });
  for (const period of periods) await accountingPeriodService.closePeriod(companyId, period.id);
  await fiscalYearService.close(companyId, fiscalYearId);
}

const finalize = (id: string, as = cookie) =>
  request(app).post(`${api}/${id}/finalize`).set('Cookie', as);
const unfinalize = (id: string, as = cookie) =>
  request(app).post(`${api}/${id}/unfinalize`).set('Cookie', as);
const objects = () => listObjectKeys(companyKeyPrefix(companyId));

// A file's bytes as a Buffer, whatever its type.
const download = (fileId: string, as = cookie) =>
  request(app)
    .get(`/api/files/${fileId}/content`)
    .set('Cookie', as)
    .buffer(true)
    .parse((response, callback) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });

// A draft of 2026 with nothing missing but the closing of the year.
async function readyDraft(): Promise<string> {
  const id = (await create(fy2026)).body.data.id;
  expect((await put(id, body())).status).toBe(200);
  return id;
}

describe('finalizing a financial statement', () => {
  it('is refused while something is missing, and leaves the draft as it was', async () => {
    const id = await readyDraft();
    const res = await finalize(id);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/FISCAL_YEAR_OPEN/);
    expect((await get(id)).body.data.status).toBe('DRAFT');
    expect(await objects()).toEqual([]);
  });

  it('freezes the statement and stores its PDF', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    const res = await finalize(id);
    expect(res.status).toBe(200);
    const statement = res.body.data;
    expect(statement).toMatchObject({ status: 'FINAL', problems: [], warnings: [] });
    expect(statement.finalizedAt).not.toBeNull();
    expect(statement.pdfFile).toEqual({
      id: expect.any(String),
      name: expect.stringMatching(/^Tilinpäätös .*\.pdf$/),
      size: expect.any(Number),
    });
    expect(await objects()).toEqual([`${companyKeyPrefix(companyId)}${statement.pdfFile.id}`]);

    const pdf = await download(statement.pdfFile.id);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('keeps the frozen document, whatever changes afterwards', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    await finalize(id);
    const before = (await getDocument(id)).body.data;
    await prisma.company.update({ where: { id: companyId }, data: { name: 'Uusi Nimi Oy', domicile: 'Turku' } });
    const after = (await getDocument(id)).body.data;
    expect(after).toEqual(before);
    expect(after.company.domicile).toBe('Helsinki');
  });

  it('can no longer be changed, deleted or finalized again', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    await finalize(id);
    expect((await put(id, body())).status).toBe(409);
    expect((await remove(id)).status).toBe(409);
    expect((await finalize(id)).status).toBe(409);
  });

  it('keeps its fiscal year closed until it is returned to a draft', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    const pdfId = (await finalize(id)).body.data.pdfFile.id;
    await expect(fiscalYearService.reopen(companyId, fy2026)).rejects.toMatchObject({ statusCode: 409 });

    const res = await unfinalize(id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'DRAFT', finalizedAt: null, pdfFile: null });
    expect((await request(app).get(`/api/files/${pdfId}`).set('Cookie', cookie)).status).toBe(404);
    expect(await objects()).toEqual([]);
    expect((await unfinalize(id)).status).toBe(409);
    await expect(fiscalYearService.reopen(companyId, fy2026)).resolves.toMatchObject({ status: 'OPEN' });
  });

  it('keeps its PDF out of the hands of the files API', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    const pdfId = (await finalize(id)).body.data.pdfFile.id;
    expect((await request(app).delete(`/api/files/${pdfId}`).set('Cookie', cookie)).status).toBe(409);
    const entry = await prisma.journalEntry.findFirstOrThrow({ where: { companyId } });
    const linked = await request(app)
      .patch(`/api/files/${pdfId}`)
      .set('Cookie', cookie)
      .send({ journalEntryId: entry.id });
    expect(linked.status).toBe(409);
    const unlinked = await request(app).get('/api/files').query({ unlinked: 'true' }).set('Cookie', cookie);
    expect(unlinked.body.data.map((f: { id: string }) => f.id)).not.toContain(pdfId);
  });

  it('is for an accountant; everyone reads the PDF', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    const ledger = await addMember(companyId, 'LEDGER');
    expect((await finalize(id, ledger.cookie)).status).toBe(403);
    const pdfId = (await finalize(id)).body.data.pdfFile.id;
    expect((await unfinalize(id, ledger.cookie)).status).toBe(403);
    const viewer = await addMember(companyId, 'VIEWER');
    expect((await download(pdfId, viewer.cookie)).status).toBe(200);
    const other = await createTestContext('ADMIN');
    expect((await finalize(id, other.cookie)).status).toBe(404);
  });

  it('stays a draft when the PDF cannot be stored', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(objectStorage, 'put').mockRejectedValueOnce(new Error('storage is down'));
    expect((await finalize(id)).status).toBe(500);
    expect((await get(id)).body.data).toMatchObject({ status: 'DRAFT', pdfFile: null });
    expect(await prisma.storedFile.count({ where: { companyId } })).toBe(0);
  });
});

const confirm = (id: string, payload: Record<string, unknown>, as = cookie) =>
  request(app).put(`${api}/${id}/confirmation`).set('Cookie', as).send(payload);
const generateIxbrl = (id: string, as = cookie) =>
  request(app).post(`${api}/${id}/ixbrl`).set('Cookie', as);
const CONFIRMATION = { confirmedOn: '2027-04-20', profitDecision: 'Voitto siirretään voittovaroihin.' };

describe('confirming a financial statement', () => {
  it('records the general meeting\'s confirmation of a final statement', async () => {
    const id = await readyDraft();
    expect((await confirm(id, CONFIRMATION)).status).toBe(409);
    await closeYear(fy2026);
    await finalize(id);
    const res = await confirm(id, CONFIRMATION);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject(CONFIRMATION);
    expect((await get(id)).body.data).toMatchObject(CONFIRMATION);
  });

  it('needs a date after the fiscal year and a decision', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    await finalize(id);
    expect((await confirm(id, { ...CONFIRMATION, confirmedOn: '2026-12-31' })).status).toBe(400);
    expect((await confirm(id, { ...CONFIRMATION, profitDecision: '  ' })).status).toBe(400);
    expect((await confirm(id, { confirmedOn: '2027-04-20' })).status).toBe(400);
    expect((await get(id)).body.data.confirmedOn).toBeNull();
  });

  it('is for an accountant, and goes when the statement is returned to a draft', async () => {
    const id = await readyDraft();
    await closeYear(fy2026);
    await finalize(id);
    const ledger = await addMember(companyId, 'LEDGER');
    expect((await confirm(id, CONFIRMATION, ledger.cookie)).status).toBe(403);
    await confirm(id, CONFIRMATION);
    const draft = (await unfinalize(id)).body.data;
    expect(draft).toMatchObject({ confirmedOn: null, profitDecision: null });
  });
});

describe('the digital financial statement', () => {
  it('needs a confirmed final statement', async () => {
    const id = await readyDraft();
    expect((await generateIxbrl(id)).status).toBe(409);
    await closeYear(fy2026);
    await finalize(id);
    const unconfirmed = await generateIxbrl(id);
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.message).toMatch(/confirmation/);
  });

  it('is not made for a fiscal year no taxonomy has been mapped for', async () => {
    const id = await readyDraft();
    expect((await get(id)).body.data.digitalStatementAvailable).toBe(false);
    await closeYear(fy2026);
    await finalize(id);
    await confirm(id, CONFIRMATION);
    const res = await generateIxbrl(id);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/not available/);
    expect((await get(id)).body.data.ixbrlFile).toBeNull();
  });

  it('is made by an accountant only', async () => {
    const id = await readyDraft();
    const ledger = await addMember(companyId, 'LEDGER');
    expect((await generateIxbrl(id, ledger.cookie)).status).toBe(403);
  });
});
