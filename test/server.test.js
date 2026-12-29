// Runs the Worker in Cloudflare's own runtime against a fake SEC. Figures for IonQ are real rows copied from data.sec.gov.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const KEY = 'test_key-1234567890';
const script = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const ago = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const row = (start, end, val, form, filed) => ({ ...(start ? { start } : {}), end, val, accn: 'x', form, filed });
const equity = { units: { USD: [row('', '2017-12-31', 1, '10-K', '2018-02-01'), row('', '2020-12-31', 5000010, '10-K', '2021-03-25'), row('', '2020-12-31', 53703000, '10-Q', '2021-11-15'), row('', '2020-12-31', 53703000, '10-K', '2023-03-30'), row('', '2025-12-31', 3799517000, '10-K', '2026-02-25'), row('', '2026-09-30', 4990373000, '10-Q', '2026-11-05')] } };
const capex = { units: { USD: [row('2025-01-01', '2025-09-30', 7628000, '10-Q', '2025-11-05'), row('2026-01-01', '2026-09-30', 34924000, '10-Q', '2026-11-05')] } };
const found = { hits: { total: { value: 1 }, hits: [{ _id: '0001193125-26-449829:ionq-20260930.htm', _source: { ciks: ['0001824920'], period_ending: '2026-09-30', display_names: ['IonQ, Inc. (IONQ) (CIK 0001824920)'], file_date: '2026-11-05', form: '10-Q', file_type: '10-Q' } }] } };
const company = { name: 'IonQ, Inc.', tickers: ['IONQ'], exchanges: ['NYSE'], sicDescription: 'Services', fiscalYearEnd: '1231', filings: { recent: {
  form: ['4', '10-Q', '8-K', '4', '4/A', '10-K/A', '4'], filingDate: [ago(5), ago(54), ago(54), ago(60), ago(70), ago(200), ago(300)], reportDate: ['', '2026-09-30', '', '', '', '', ''], items: ['', '', '2.02,9.01', '', '', '', ''],
  accessionNumber: ['0001-26-000001', '0001193125-26-449829', '0001-26-000003', '0001-26-000004', '0001-26-000005', '0001-26-000006', '0001-26-000007'], primaryDocument: ['xslF345X05/form4.xml', 'q.htm', 'a.htm', 'xslF345X05/f2.xml', 'xslF345X05/f3.xml', 'k.htm', 'xslF345X05/f4.xml'] } } };
const form4 = (code, shares, price, plan) => `<?xml version="1.0"?><ownershipDocument><reportingOwner><reportingOwnerId><rptOwnerName>Perez &amp; Ana</rptOwnerName></reportingOwnerId><reportingOwnerRelationship><isDirector>1</isDirector><officerTitle>${code === 'S' ? 'CFO' : ''}</officerTitle></reportingOwnerRelationship></reportingOwner><aff10b5One>${plan}</aff10b5One><nonDerivativeTable><nonDerivativeTransaction><transactionDate><value>2026-12-20</value></transactionDate><transactionCoding><transactionCode>${code}</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>${shares}</value></transactionShares><transactionPricePerShare><value>${price}</value><footnoteId id="F1"/></transactionPricePerShare></transactionAmounts></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>`;
const tickers = JSON.stringify({ 0: { cik_str: 7, ticker: 'ZZ7', title: 'Odd "name" Inc' }, 1: { cik_str: 1824920, ticker: 'IONQ', title: 'IonQ, Inc.' }, 2: { cik_str: 1067983, ticker: 'BRK-B', title: 'BERKSHIRE' } });
const filler = `<p style="x">${'Filler with figures 1,234. '.repeat(40)}</p>`;
const report = `<html><body>${filler.repeat(2500)}<p>our <b>disclosure controls</b> and procedures were <span>not</span>&#160;effective as of September&nbsp;30, 2026 due to a material weakness.</p>${filler.repeat(900)}</body></html>`;

let mode = '';
let calls = [];
const sec = async (request) => {
  const u = new URL(request.url);
  calls.push({ at: Date.now(), href: u.href, agent: request.headers.get('user-agent') });
  if (mode === 'refuse') return new Response('no', { status: 403 });
  if (mode === 'refuse once') { mode = ''; return new Response('no', { status: 403 }); }
  if (typeof mode === 'number' && mode > 0) { mode--; return new Response('{}', { status: 500 }); }
  if (mode === 'garbage') return new Response('<html>', { status: 200 });
  const p = u.pathname;
  if (u.hostname === 'github.com') {
    const row = (tk, filed, name, x = 'P|ST|1001|15000|SP') => `${tk}|2026-11-01|${filed}|${x}|${name}|CA11|D|2026/200${tk.length}|a note`;
    const L = [row('AAPL', '2026-12-20', 'Ann Lee'), row('AAPL', '2026-12-01', 'Bob Ray', 'S*|OP|50000001||ME'), row('AAPL', '2024-01-05', 'Ann Lee'), row('AAPLX', '2026-12-20', 'Ann Lee'), row('MSFT', '2026-12-10', 'Ann Lee')];
    if (p.endsWith('/congress.tsv')) return new Response(`head|x\n${L.join('\n')}\n`);
    if (p.endsWith('/congress-by-member.tsv')) return new Response(`member|x\n${[...L].sort((a, b) => (a.split('|')[8] < b.split('|')[8] ? -1 : 1)).map((l) => `${l.split('|')[8]}|${l}`).join('\n')}\n`);
    if (p.endsWith('/congress-recent.tsv')) return new Response(`head|x\n${L.filter((l) => l.includes('|2026-12')).join('\n')}\n`);
    if (p.endsWith('/congress-members.json')) return Response.json({ updated: '2026-12-29', names: ['Ann Lee', 'Bob Ray'], members: [{ member: 'Ann Lee' }, { member: 'Bob Ray' }] });
  }
  if (u.hostname === 'api.finra.org') {
    const q = await request.json(); finra.push(q);
    if (q.compareFilters?.[0].fieldValue === 'NONE') return new Response(null, { status: 204 });
    return Response.json([{ symbolCode: 'IONQ', issueName: 'IonQ, Inc.', settlementDate: '2026-11-30', currentShortPositionQuantity: 60000000, averageDailyVolumeQuantity: 20000000, daysToCoverQuantity: 3, changePercent: -2 }, { symbolCode: 'IONQ', issueName: 'IonQ, Inc.', settlementDate: '2026-12-15', currentShortPositionQuantity: 66000000, averageDailyVolumeQuantity: 20000000, daysToCoverQuantity: 3.3, changePercent: 10 }]);
  }
  if (u.hostname === 'finnhub.io') {
    const key = request.headers.get('x-finnhub-token');
    if (key !== 'fh_key') return new Response('{}', { status: 401 });
    assert.ok(!u.href.includes('fh_key'));
    if (p.endsWith('/stock/earnings')) return Response.json([{ actual: 1.4, estimate: 1.3, period: '2026-06-30', quarter: 1, year: 2027, surprisePercent: 7.69 }, { actual: null, estimate: 1.5, period: '2026-09-30', surprisePercent: null }]);
    if (p.endsWith('/calendar/earnings')) return Response.json({ earningsCalendar: [{ date: ago(-30), hour: 'amc', quarter: 3, year: 2027, epsEstimate: 1.6, revenueEstimate: 5e9 }] });
    if (p.endsWith('/company-news')) return Response.json([{ datetime: 1798560000, headline: 'Old &amp; new', source: 'Reuters', summary: '<b>x</b>', url: 'https://example.com/a' }, { datetime: 1798570000, headline: 'Later', source: 'CNBC', summary: '', url: 'https://example.com/b' }, { datetime: 1, headline: 'Bad', url: 'javascript:1' }]);
    return Response.json([{ period: '2026-11-01', strongBuy: 1, buy: 2, hold: 3, sell: 0, strongSell: 0 }, { period: '2026-12-01', strongBuy: 2, buy: 2, hold: 3, sell: 0, strongSell: 0 }]);
  }
  if (p.includes('/daily-index/')) {
    const d = p.match(/form\.(\d+)\.idx/)[1];
    if (d === ago(0).replace(/-/g, '')) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
    const row = (f, n) => `${f.padEnd(18)}${'SOME CO'.padEnd(62)}1234        ${d}    edgar/data/${n % 2 ? 55 : 66}/0001-${d.slice(2)}-${String(n >> 1).padStart(6, '0')}.txt`;
    return new Response(['Form Type   Company', '---', row('3', 90), ...Array.from({ length: 80 }, (_, i) => row('4', i)), row('4/A', 92), row('424B2', 94)].join('\n'));
  }
  if (/\/0001-\d+-\d+\.txt$/.test(p)) {
    const n = +p.slice(-10, -4); scanned.push(p);
    const doc = (code, person, role, usd, plan = 0) => `<SEC-DOCUMENT><ownershipDocument><issuer><issuerCik>000${700 + (n % 2)}</issuerCik><issuerName>Acme &amp; Co ${n % 2}</issuerName><issuerTradingSymbol>acm${n % 2 ? 'b' : 'a'}</issuerTradingSymbol></issuer><reportingOwner><reportingOwnerId><rptOwnerCik>${person}</rptOwnerCik><rptOwnerName>Person ${person}</rptOwnerName></reportingOwnerId><reportingOwnerRelationship><isDirector>${role === 'Director' ? 1 : 0}</isDirector><isOfficer>${role === 'Director' || role === 'big' ? 0 : 1}</isOfficer><isTenPercentOwner>${role === 'big' ? 1 : 0}</isTenPercentOwner>${role === 'Director' || role === 'big' ? '' : `<officerTitle>${role}</officerTitle>`}</reportingOwnerRelationship></reportingOwner><aff10b5One>${plan}</aff10b5One><nonDerivativeTransaction><transactionDate><value>${ago(5)}</value></transactionDate><transactionCoding><transactionCode>${code}</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>1000</value></transactionShares><transactionPricePerShare><value>${usd / 1000}</value></transactionPricePerShare></transactionAmounts><postTransactionAmounts><sharesOwnedFollowingTransaction><value>5000</value></sharesOwnedFollowingTransaction></postTransactionAmounts></nonDerivativeTransaction></ownershipDocument>`;
    if (!p.includes(`0001-${firstDay().slice(2)}`)) return new Response(doc('S', 1, 'Director', 5e5));
    return new Response(n === 0 ? doc('P', 11, 'Director', 90000) : n === 2 ? doc('P', 12, 'Chief Executive Officer', 150000) : n === 4 ? doc('P', 13, 'Director', 30000) : n === 6 ? doc('P', 14, 'big', 9e8) : n === 8 ? doc('P', 15, 'Director', 90000, 1) : n === 1 ? doc('P', 16, 'Director', 90000) : doc('F', 17, 'EVP', 100));
  }
  if (p.endsWith('company_tickers.json')) return new Response(tickers);
  if (p.endsWith('/StockholdersEquity.json')) return Response.json(equity);
  if (p.includes('PaymentsToAcquire')) return Response.json(capex);
  if (p.includes('companyconcept')) return new Response('', { status: 404 });
  if (p.includes('/submissions/')) return Response.json(company);
  if (u.hostname === 'efts.sec.gov') return Response.json(found);
  if (p.endsWith('form4.xml')) return new Response(form4('S', 1000, 30.5, 1));
  if (p.endsWith('f2.xml')) return new Response(form4('P', 10, 20, 0));
  if (p.endsWith('f3.xml')) return new Response(form4('S', 5, 20, 0));
  if (p.endsWith('/press.htm')) return new Response(press);
  if (p.endsWith('.htm')) return new Response(report);
  return new Response('?', { status: 500 });
};
const start = async (bindings) => { const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script, compatibilityDate: '2026-06-01', bindings, durableObjects: { PACE: { className: 'Pace', useSQLite: true }, MARKET: { className: 'Market', useSQLite: true } }, outboundService: sec })); const base = await mf.ready; return { mf, at: (p) => new URL(p, base) }; };

const press = `<html><head><title>x</title><style>p{color:red}</style></head><body><p>Company Reports Third Quarter Results</p><p>Raises Revenue Guidance to $505 Million&#x2019;s range &#x25cf; Record</p><p>${'More text. '.repeat(900)}</p><p>Our guidance is new.</p></body></html>`;
const finra = [];
const scanned = [];
const firstDay = () => { for (let i = 1; ; i++) { const w = new Date(`${ago(i)}T12:00:00Z`).getUTCDay(); if (w && w < 6) return ago(i).replace(/-/g, ''); } };
let priv; let open; let empty; let plus; let wrong; let client;
before(async () => {
  [priv, open, empty, plus, wrong] = await Promise.all([start({ CONTACT_EMAIL: 'me@example.com', ACCESS_KEY: KEY, PUBLIC_MODE: 'no' }), start({ CONTACT_EMAIL: 'me@example.com', ACCESS_KEY: '', PUBLIC_MODE: 'yes', FINNHUB_KEY: 'fh_key' }), start({ PUBLIC_MODE: 'no' }), start({ CONTACT_EMAIL: 'me@example.com', ACCESS_KEY: KEY, FINNHUB_KEY: 'fh_key', MARKET_SCAN: 'yes' }), start({ CONTACT_EMAIL: 'me@example.com', ACCESS_KEY: KEY, FINNHUB_KEY: 'bad' })]);
  client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(priv.at(`/${KEY}/mcp`)));
});
after(async () => { await client.close(); await Promise.all([priv, open, empty, plus, wrong].map((s) => s.mf.dispose())); });
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
const post = (server, path, body, headers = {}) => fetch(server.at(path), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };

test('lists nine read-only tools with titles', async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 9);
  for (const t of tools) { assert.ok(t.annotations.readOnlyHint && t.annotations.title && t.name.length <= 64 && t.description.length < 420, t.name); assert.equal(t.inputSchema.type, 'object'); }
});
test('find_company', async () => {
  assert.deepEqual(await call('find_company', { ticker: 'ionq' }), { cik: 1824920, ticker: 'IONQ', name: 'IonQ, Inc.' });
  assert.equal((await call('find_company', { ticker: 'BRK.B' })).cik, 1067983);
  assert.equal((await call('find_company', { ticker: 'ZZ7' })).name, 'Odd "name" Inc');
  assert.match((await call('find_company', { ticker: 'NOPE' })).error, /no company/);
  assert.match((await call('find_company', { ticker: '../x' })).error, /must look like/);
});
test('get_financial_facts keeps the last value and the first date', async () => {
  const r = await call('get_financial_facts', { cik: 1824920, concepts: ['StockholdersEquity', 'us-gaap:PaymentsToAcquirePropertyPlantAndEquipment', 'Missing', '../../x'] });
  assert.deepEqual(r.facts.StockholdersEquity.rows[0], [null, '2020-12-31', 53703000, '2021-03-25', '2023-03-30', '10-K']);
  assert.equal(r.facts.StockholdersEquity.rows.length, 3);
  assert.deepEqual(r.facts['us-gaap:PaymentsToAcquirePropertyPlantAndEquipment'].rows[1].slice(0, 3), ['2026-01-01', '2026-09-30', 34924000]);
  assert.deepEqual(r.missing.sort(), ['../../x', 'Missing']);
  assert.match((await call('get_financial_facts', { cik: 1, concepts: Array(9).fill(0).map((_, i) => `A${i}`) })).error, /1 to 8/);
  assert.match((await call('get_financial_facts', { cik: 'abc', concepts: ['A'] })).error, /cik must be/);
});
test('list_filings filters forms and keeps amendments', async () => {
  const r = await call('list_filings', { cik: '0001824920', forms: ['10-K', '8-k'] });
  assert.deepEqual(r.filings.map((f) => f.form), ['8-K', '10-K/A']);
  assert.equal(r.filings[0].url, 'https://www.sec.gov/Archives/edgar/data/1824920/000126000003/a.htm');
});
test('get_insider_trades separates purchases, sales and plans', async () => {
  const r = await call('get_insider_trades', { cik: 1824920 });
  assert.deepEqual([r.market_purchases_usd, r.market_sales_usd, r.planned_sales_usd, r.forms_read, r.forms_left], [200, 30500, 30500, 3, 0]);
  assert.ok(r.trades.some((t) => t.name === 'Perez & Ana' && t.role === 'CFO') && r.trades.some((t) => t.role === 'Director'));
});
test('search_filing_text builds links and never asks for amendments only', async () => {
  calls = [];
  const r = await call('search_filing_text', { query: '"not effective"', cik: 1824920, forms: ['10-K', '10-K/A', '10-Q'] });
  assert.equal(r.results[0].url, 'https://www.sec.gov/Archives/edgar/data/1824920/000119312526449829/ionq-20260930.htm');
  assert.equal(new URL(calls.at(-1).href).searchParams.get('forms'), '10-K,10-Q');
});
test('read_filing_excerpt quotes a multi-megabyte report', async () => {
  const url = 'https://www.sec.gov/Archives/edgar/data/1824920/1/q.htm';
  const r = await call('read_filing_excerpt', { url, phrase: 'NOT effective', length: 800 });
  assert.match(r.text, /disclosure controls and procedures were not effective as of September 30, 2026/);
  assert.ok(r.text.length <= 805 && !/[<>]/.test(r.text));
  assert.equal((await call('read_filing_excerpt', { url, phrase: 'going concern' })).found, false);
});
test('read_filing_excerpt reads a press release from the beginning', async () => {
  const url = 'https://www.sec.gov/Archives/edgar/data/1824920/1/press.htm';
  const r = await call('read_filing_excerpt', { url, length: 8000 });
  assert.ok(r.text.startsWith("Company Reports Third Quarter Results Raises Revenue Guidance to $505 Million's range \u25cf Record"));
  assert.equal(r.text.length, 8001);
  assert.match((await call('read_filing_excerpt', { url, phrase: 'guidance', length: 300 })).text, /Raises Revenue Guidance to/);
});
test('reads nothing outside SEC archives', async () => {
  for (const url of ['https://evil.com/a', 'http://www.sec.gov/Archives/edgar/data/1/a', 'https://www.sec.gov/Archives/edgar/data/../../x', 'https://www.sec.gov@evil.com/Archives/edgar/data/1']) assert.match((await call('read_filing_excerpt', { url, phrase: 'a' })).error, /must be a document/);
});
test('search waits out the short failures of the SEC index', async () => {
  mode = 3; assert.equal((await call('search_filing_text', { query: '"flaky one"' })).results.length, 1);
  mode = 4; assert.match((await call('search_filing_text', { query: '"flaky two"' })).error, /error 500/);
  mode = '';
});
test('explains failures and retries once', async () => {
  const ask = () => call('get_financial_facts', { cik: 1824920, concepts: ['StockholdersEquity'] });
  mode = 'refuse once'; assert.ok((await ask()).facts.StockholdersEquity);
  mode = 'refuse'; assert.match((await ask()).error, /CONTACT_EMAIL/);
  mode = 'garbage'; assert.match((await ask()).error, /could not read/);
  mode = '';
});
test('stays under the SEC limit, also across parallel calls, and says who it is', async () => {
  calls = [];
  const names = (p) => Array.from({ length: 8 }, (_, i) => `${p}${i}`);
  await Promise.all([call('get_financial_facts', { cik: 1, concepts: names('A') }), call('get_financial_facts', { cik: 1, concepts: names('B') })]);
  const t = calls.map((c) => c.at);
  assert.equal(calls.length, 16);
  assert.ok(15 / ((t.at(-1) - t[0]) / 1000) < 9.5);
  assert.ok(calls.every((c) => /^edgar-bridge-mcp\/[\d.]+ \(me@example\.com\)$/.test(c.agent)));
});
test('private mode hides everything without the key', async () => {
  for (const p of ['/mcp', '/', '/wrong/mcp', '/.well-known/oauth-protected-resource']) assert.equal((await fetch(priv.at(p))).status, 404);
  assert.equal((await post(priv, '/mcp', ping)).status, 404);
  assert.ok(!(await (await fetch(priv.at('/'))).text()).includes(KEY));
});
test('public mode answers at /mcp and its page does not call the SEC', async () => {
  assert.deepEqual(await (await post(open, '/mcp', ping)).json(), { jsonrpc: '2.0', id: 1, result: {} });
  calls = [];
  const page = await (await fetch(open.at('/'))).text();
  assert.ok(page.includes('/mcp') && calls.length === 0);
});
test('unconfigured server explains what is missing', async () => {
  const page = await (await fetch(empty.at('/'), { headers: { 'accept-language': 'es-MX' } })).text();
  assert.ok(page.includes('Falta un detalle') && page.includes('CONTACT_EMAIL') && page.includes('ACCESS_KEY') && !page.includes('/mcp'));
  assert.equal((await post(empty, '/mcp', ping)).status, 404);
});
test('setup page checks the SEC and gives the address', async () => {
  const page = await (await fetch(priv.at(`/${KEY}`))).text();
  assert.ok(page.includes('Your bridge works') && page.includes(`/${KEY}/mcp`) && page.includes('$4.99 billion'));
});
test('protocol edges', async () => {
  const at = `/${KEY}/mcp`;
  assert.equal((await fetch(priv.at(at))).status, 405);
  assert.equal((await post(priv, at, '{x')).status, 400);
  assert.equal((await post(priv, at, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.equal((await post(priv, at, ping, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(priv, at, ping, { origin: 'https://claude.ai.evil.example' })).status, 403);
  assert.equal((await post(priv, at, ping, { origin: 'https://claude.ai' })).status, 200);
  assert.equal((await (await post(priv, at, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'constructor' } })).json()).error.code, -32602);
  for (const [ask, get] of [['2025-06-18', '2025-06-18'], ['2099-01-01', '2025-11-25']]) assert.equal((await (await post(priv, at, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: ask } })).json()).result.protocolVersion, get);
});
test('get_congress_trades by ticker, by member and the latest', async () => {
  const a = await call('get_congress_trades', { ticker: 'aapl' });
  assert.deepEqual(a.trades.map((t) => [t.member, t.type, t.asset, t.amount_low, t.amount_high, t.owner, t.delay_days]), [['Ann Lee', 'purchase', 'stock', 1001, 15000, 'spouse', 49], ['Bob Ray', 'partial sale', 'option', 50000001, null, 'self', 30]]);
  assert.equal(a.trades[0].url, 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/2004.pdf');
  assert.equal((await call('get_congress_trades', { ticker: 'AAPL', days: 1095 })).total, 3);
  assert.deepEqual((await call('get_congress_trades', { member: 'lee' })).trades.map((t) => t.ticker).sort(), ['AAPL', 'AAPLX', 'MSFT']);
  assert.match((await call('get_congress_trades', { member: 'nobody' })).error, /No House member/);
  assert.deepEqual((await call('get_congress_trades', { limit: 2 })).trades.map((t) => t.ticker).sort(), ['AAPL', 'AAPLX']);
  assert.equal((await call('get_congress_summary', { limit: 1 })).members.length, 1);
});
test('market scan reads every Form 4 once, a few at a time, and finds the group', async () => {
  const worker = await plus.mf.getWorker();
  const ask = async () => JSON.parse((await (await post(plus, `/${KEY}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_market_insider_buys', arguments: {} } })).json()).result.content[0].text);
  assert.equal((await ask()).forms_read, 0);
  // No list for today, the list of the last business day, and three visits for its 40 forms.
  for (let i = 0; i < 5; i++) await worker.scheduled({ cron: '*/2 * * * *' });
  const r = await ask();
  assert.equal(scanned.length, 40); assert.equal(new Set(scanned).size, 40);
  assert.deepEqual([r.forms_read, r.forms_left, r.days], [40, 0, 1]);
  assert.deepEqual(r.companies.map((c) => [c.ticker, c.company, c.buyers, c.boss, c.usd]), [['ACMA', 'Acme & Co 0', 3, true, 270000]]);
  assert.deepEqual([r.companies[0].people[0].role, r.companies[0].people[0].increase, r.companies[0].people.length], ['Chief Executive Officer', 0.25, 3]);
  assert.match(r.companies[0].people[0].url, /edgar\/data\/(55|66)\/0001\d{12}\/0001-\d{6}-\d{6}-index\.htm$/);
  const quiet = await priv.mf.getWorker(); const before = calls.length; await quiet.scheduled({ cron: '*/2 * * * *' }); assert.equal(calls.length, before);
});
test('get_short_interest', async () => {
  const r = await call('get_short_interest', { ticker: 'ionq' });
  assert.deepEqual([r.name, r.periods[0].settlement_date, r.periods[0].shares_short, r.periods[0].days_to_cover, r.periods.length], ['IonQ, Inc.', '2026-12-15', 66000000, 3.3, 2]);
  await call('get_short_interest', { ticker: 'BRK-B' });
  assert.deepEqual(finra.at(-1).domainFilters[0].values, ['BRK.B', 'BRK/B', 'BRK B', 'BRKB']);
  assert.deepEqual((await call('get_short_interest', { ticker: 'NONE' })).periods, []);
});
test('Finnhub tools appear only with a key, and never on a public server', async () => {
  const rpc = async (server, path, method, params) => (await (await post(server, path, { jsonrpc: '2.0', id: 1, method, params })).json());
  const names = async (server, path) => (await rpc(server, path, 'tools/list')).result.tools.map((x) => x.name);
  const at = `/${KEY}/mcp`;
  assert.equal((await names(priv, at)).length, 9);
  assert.equal((await names(open, '/mcp')).length, 9);
  assert.equal((await names(plus, at)).length, 13);
  assert.equal((await rpc(open, '/mcp', 'tools/call', { name: 'get_earnings', arguments: { ticker: 'IONQ' } })).error.code, -32602);
  const use = async (server, name, args) => { const r = (await rpc(server, at, 'tools/call', { name, arguments: args })).result; return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
  const e = await use(plus, 'get_earnings', { ticker: 'brk-b' });
  assert.deepEqual([e.ticker, e.history[0].quarter_end, e.history[0].eps_actual, e.history[1].eps_actual, e.history[1].fiscal_quarter, e.next.fiscal_year, e.next.time], ['BRK.B', '2026-09-30', null, 1.4, 1, 2027, 'after market close']);
  const n = await use(plus, 'get_company_news', { ticker: 'IONQ' });
  assert.deepEqual(n.news.map((x) => x.headline), ['Later', 'Old & new']);
  assert.equal((await use(plus, 'get_analyst_ratings', { ticker: 'IONQ' })).months[0].month, '2026-12');
  assert.match((await use(wrong, 'get_earnings', { ticker: 'IONQ' })).error, /FINNHUB_KEY/);
  assert.match((await use(plus, 'get_earnings', { ticker: 'a b' })).error, /must look like/);
});
