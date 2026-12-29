// EDGAR Bridge: a small, read-only MCP server for the public SEC EDGAR APIs.
// Runs on Cloudflare Workers (free plan). No dependencies, no storage, no tracking.
// Copyright (c) 2026 E.Trousselle. MIT License.
// Independent project. Not affiliated with or endorsed by the U.S. SEC.

const VERSION = '0.4.1';
// Files that data/ writes once a day. A copy of this project can point to its own with DATA_URL.
const DATA_URL = 'https://github.com/Etrousseller24/edgar-bridge-mcp-etrousselle/releases/download/data';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// Settings come from the Worker's variables. Never write them in this file: the repository is public.
//   CONTACT_EMAIL  required  The SEC asks automated tools to say who they are.
//   ACCESS_KEY     private   16 to 80 letters, numbers, - or _. Your address becomes /<ACCESS_KEY>/mcp
//   PUBLIC_MODE    optional  "yes" opens /mcp to everyone and ignores ACCESS_KEY.
//   FINNHUB_KEY    optional  A free Finnhub key adds three tools: earnings against estimates, company news and analyst ratings.
//                            Ignored in public mode, because Finnhub's free plan is for personal use.
//   MARKET_SCAN    optional  "yes" reads every Form 4 of the market, little by little, to find insider buying.
const settings = (env) => {
  const email = str(env.CONTACT_EMAIL).trim();
  const key = str(env.ACCESS_KEY).trim();
  const open = /^(yes|true|1|si|sí)$/i.test(str(env.PUBLIC_MODE).trim());
  return { email, key, open, emailOk: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), keyOk: /^[A-Za-z0-9_-]{16,80}$/.test(key), pace: env.PACE, market: env.MARKET, scan: !!env.MARKET && /^yes$/i.test(str(env.MARKET_SCAN).trim()), data: str(env.DATA_URL).trim().replace(/\/$/, '') || DATA_URL, finnhub: open ? '' : str(env.FINNHUB_KEY).trim() };
};

// ---------------------------------------------------------------- helpers
const str = (x) => (x === null || x === undefined ? '' : String(x));
const arr = (x) => (Array.isArray(x) ? x : []);
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (x, lo, hi, d) => Math.max(lo, Math.min(hi, Math.trunc(+x) || d));
const isDate = (x) => /^\d{4}-\d\d-\d\d$/.test(str(x));

/** An error whose message is safe and useful to show. */
class UserError extends Error {}

// ---------------------------------------------------------------- SEC client
// The SEC allows 10 requests per second. This client stays at about 7.
const SPACING_MS = 140;
let nextSlot = 0;

function localWait() {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + SPACING_MS;
  return wait;
}

/** Optional Durable Object: one shared queue, so every copy of the Worker together respects the limit. */
export class Pace {
  constructor() { this.next = 0; }
  fetch(request) {
    const slots = Math.max(1, Math.min(10, +new URL(request.url).searchParams.get('slots') || 1));
    const now = Date.now();
    const wait = Math.max(0, this.next - now);
    if (wait > 15000) return new Response('-1');
    this.next = Math.max(now, this.next) + SPACING_MS * slots;
    return new Response(String(wait));
  }
}

// Slots are booked four at a time: asking the shared queue once per request would cost too much computing time.
const BLOCK = 4;
async function book(cfg) {
  const r = await cfg.pace.get(cfg.pace.idFromName('sec')).fetch(`https://pace/?slots=${BLOCK}`);
  const wait = +(await r.text());
  if (wait < 0) throw new UserError('Too many people are using this server right now. Try again in a minute.');
  return Date.now() + wait;
}

async function takeTurn(cfg) {
  let wait;
  if (cfg.pace) {
    if (!cfg.block || cfg.block.used === BLOCK) cfg.block = { used: 0, start: book(cfg) };
    const { block } = cfg;
    const turn = block.used++;
    try { wait = (await block.start) + turn * SPACING_MS - Date.now(); } catch (e) { if (e instanceof UserError) throw e; wait = localWait(); }
  } else wait = localWait();
  if (wait > 0) await sleep(wait);
}

// Keep good answers, never errors: a stored error would come back on every retry until it expired.
const keep = (ttl) => ({ cacheEverything: true, cacheTtlByStatus: { '200-299': ttl, 404: ttl, '300-399': -1, '400-403': -1, '405-599': -1 } });

async function sec(cfg, url, { ttl = 3600, as = 'json', optional = false, tries = 2, missing = false } = {}) {
  if (!cfg.emailOk) throw new UserError('This server is not ready: its owner still has to set CONTACT_EMAIL.');
  for (let attempt = 0; ; attempt++) {
    await takeTurn(cfg);
    let r;
    try {
      r = await fetch(url, {
        headers: { 'user-agent': `edgar-bridge-mcp/${VERSION} (${cfg.email})`, accept: as === 'json' ? 'application/json' : '*/*' },
        ...(attempt ? { cache: 'no-store' } : { cf: keep(ttl) }),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      if (attempt < 1) continue;
      throw new UserError('The SEC did not answer in time. Try again.');
    }
    if (r.ok) return as === 'json' ? r.json() : r.text();
    if (r.status === 404 && (optional || missing)) return null;
    // The archive answers 403 with an AccessDenied note when a file does not exist. A real refusal looks different.
    if (missing && r.status === 403 && /AccessDenied|NoSuchKey/.test(await r.clone().text())) return null;
    if (r.status === 404) throw new UserError('The SEC has no data at that address. Check the CIK or the link.');
    if (r.status >= 500 ? attempt < tries - 1 : attempt < 1 && (r.status === 403 || r.status === 429)) {
      await r.body?.cancel();
      await sleep(r.status >= 500 ? 600 * 2 ** attempt : 1300);
      continue;
    }
    if (r.status === 429) throw new UserError('The SEC asked to slow down. Wait about 10 minutes.');
    if (r.status === 403) throw new UserError('The SEC refused the request. The owner should check that CONTACT_EMAIL is a real address.');
    throw new UserError(`The SEC answered with error ${r.status}. Try again later.`);
  }
}

async function eachLimited(list, limit, work) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => { while (i < list.length) await work(list[i++]); }));
}

const cik10 = (x) => {
  const n = str(x).trim().replace(/^0+/, '');
  if (!/^\d{1,10}$/.test(n)) throw new UserError('cik must be a number, for example 1824920. find_company returns it from a ticker.');
  return n.padStart(10, '0');
};
const archive = (cik, accession, file) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${accession.replace(/-/g, '')}/${file}`;

// ---------------------------------------------------------------- tools
let tickers = null;
let tickersUntil = 0;

async function findCompany(cfg, { ticker }) {
  const t = str(ticker).trim().toUpperCase().replace('.', '-');
  if (!/^[A-Z0-9-]{1,10}$/.test(t)) throw new UserError('ticker must look like IONQ or BRK-B.');
  if (!tickers || Date.now() > tickersUntil) {
    tickers = await sec(cfg, 'https://www.sec.gov/files/company_tickers.json', { ttl: 86400, as: 'text' });
    tickersUntil = Date.now() + 864e5;
  }
  // A text search is about ten times cheaper than parsing the whole file.
  const m = tickers.match(new RegExp(`"cik_str":\\s*(\\d+),\\s*"ticker":\\s*"${t}",\\s*"title":\\s*("(?:[^"\\\\]|\\\\.)*")`));
  if (!m) throw new UserError(`The SEC lists no company with the ticker ${t}.`);
  return { cik: +m[1], ticker: t, name: JSON.parse(m[2]) };
}

async function getFinancialFacts(cfg, { cik, concepts, since }) {
  const id = cik10(cik);
  const wanted = [...new Set(arr(concepts).map(str))];
  const from = isDate(since) ? since : day(-2400);
  if (!wanted.length || wanted.length > 8) throw new UserError('concepts must hold 1 to 8 names, for example ["Revenues", "NetIncomeLoss"].');
  const facts = {};
  const missing = [];
  await eachLimited(wanted, 5, async (concept) => {
    const [taxonomy, tag] = concept.includes(':') ? concept.split(':') : ['us-gaap', concept];
    if (!/^[a-z0-9-]{2,20}$/.test(taxonomy) || !/^[A-Za-z0-9]{2,200}$/.test(tag)) { missing.push(concept); return; }
    const data = await sec(cfg, `https://data.sec.gov/api/xbrl/companyconcept/CIK${id}/${taxonomy}/${tag}.json`, { optional: true });
    const units = Object.entries(data?.units || {}).filter(([, rows]) => arr(rows).length);
    if (!units.length) { missing.push(concept); return; }
    // With several units, keep the one that has the most recent value.
    const [unit, rows] = units.sort((a, b) => (a[1].at(-1).end < b[1].at(-1).end ? 1 : -1))[0];
    // The same period appears in many filings. Keep the latest value and the first date it was public.
    const periods = new Map();
    for (const r of rows) {
      if (r.end < from) continue;
      const k = (r.start || '') + r.end;
      const p = periods.get(k);
      if (!p) { periods.set(k, [r.start || null, r.end, r.val, r.filed, r.filed, r.form]); continue; }
      if (r.filed < p[3]) p[3] = r.filed;
      if (r.filed >= p[4]) { p[2] = r.val; p[4] = r.filed; p[5] = r.form; }
    }
    if (periods.size) facts[concept] = { unit, rows: [...periods.values()] };
    else missing.push(concept);
  });
  return { cik: +id, columns: ['start', 'end', 'value', 'first_filed', 'last_filed', 'form'], facts, missing };
}

async function submissions(cfg, id) {
  const data = await sec(cfg, `https://data.sec.gov/submissions/CIK${id}.json`, { ttl: 600 });
  const r = data.filings?.recent || {};
  const filings = arr(r.form).map((form, i) => ({ form, filed: r.filingDate[i], period: r.reportDate[i] || null, items: r.items[i] || '', accession: r.accessionNumber[i], file: r.primaryDocument[i] || '' }));
  return { data, filings };
}

async function listFilings(cfg, { cik, forms, limit, since }) {
  const id = cik10(cik);
  const { data, filings } = await submissions(cfg, id);
  const want = arr(forms).map((f) => str(f).toUpperCase());
  const match = filings.filter((f) => (!want.length || want.includes(f.form) || want.includes(f.form.replace(/\/A$/, ''))) && (!isDate(since) || f.filed >= since));
  return {
    cik: +id, name: data.name, tickers: data.tickers, exchanges: data.exchanges, industry: data.sicDescription, fiscal_year_end: data.fiscalYearEnd,
    matching: match.length,
    filings: match.slice(0, clamp(limit, 1, 60, 20)).map((f) => ({ form: f.form, filed: f.filed, period: f.period, items: f.items, url: f.file ? archive(id, f.accession, f.file) : null })),
  };
}

const plain = (s) => str(s).replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160|#xa0);/gi, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&(?:quot|#34|#822[01]);/g, '"').replace(/&(?:apos|#39|#821[67]);/g, "'").replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => `&#${parseInt(n, 16)};`).replace(/&#(?:822[01]);/g, '"').replace(/&#(?:821[67]);/g, "'").replace(/&#(\d{1,7});/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff))).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const field = (xml, tag) => { const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`)); return m ? plain(m[1]) : ''; };
const number = (s) => { const x = s.replace(/[,$]/g, ''); return x === '' || !Number.isFinite(+x) ? null : +x; };
const yes = (s) => s === '1' || s.toLowerCase() === 'true';

async function getInsiderTrades(cfg, { cik, days, skip }) {
  const id = cik10(cik);
  const from = day(-clamp(days, 1, 730, 180));
  const { filings } = await submissions(cfg, id);
  const all = filings.filter((f) => /^4(\/A)?$/.test(f.form) && f.filed >= from && /\.xml$/i.test(f.file));
  const start = Math.max(0, Math.trunc(+skip) || 0);
  const batch = all.slice(start, start + 10);
  const trades = [];
  let unread = 0;
  await eachLimited(batch, 5, async (f) => {
    const url = archive(id, f.accession, f.file.split('/').pop());
    let xml;
    try { xml = await sec(cfg, url, { ttl: 2592000, as: 'text' }); } catch { unread++; return; }
    const role = field(xml, 'officerTitle') || (yes(field(xml, 'isDirector')) ? 'Director' : yes(field(xml, 'isTenPercentOwner')) ? '10% owner' : '');
    for (const m of xml.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/g)) {
      trades.push({
        date: field(m[1], 'transactionDate').slice(0, 10), filed: f.filed, name: field(xml, 'rptOwnerName'), role,
        code: field(m[1], 'transactionCode'), shares: number(field(m[1], 'transactionShares')), price: number(field(m[1], 'transactionPricePerShare')),
        shares_after: number(field(m[1], 'sharesOwnedFollowingTransaction')), planned_10b5_1: yes(field(xml, 'aff10b5One')), amendment: f.form !== '4', url,
      });
    }
  });
  const total = (test) => Math.round(trades.filter((t) => !t.amendment && test(t)).reduce((sum, t) => sum + (t.shares || 0) * (t.price || 0), 0));
  return {
    cik: +id, since: from,
    market_purchases_usd: total((t) => t.code === 'P'), market_sales_usd: total((t) => t.code === 'S'), planned_sales_usd: total((t) => t.code === 'S' && t.planned_10b5_1),
    forms_read: batch.length - unread, forms_unread: unread, forms_left: Math.max(0, all.length - start - batch.length),
    note: 'Code P is a market purchase and S a market sale. Totals cover only the forms read in this call and leave amendments out.',
    trades: trades.sort((a, b) => (a.date < b.date ? 1 : -1)),
  };
}

async function searchFilingText(cfg, { query, cik, forms, since, until }) {
  const q = str(query).trim();
  if (q.length < 3 || q.length > 300) throw new UserError('query must have 3 to 300 characters, for example "\\"not effective\\"".');
  const url = new URL('https://efts.sec.gov/LATEST/search-index');
  const p = url.searchParams;
  p.set('q', q);
  if (str(cik)) p.set('ciks', cik10(cik));
  // The index matches amendments through the base form. Asking for both 10-K and 10-K/A would return only amendments.
  const f = [...new Set(arr(forms).map((x) => str(x).toUpperCase().replace(/\/A$/, '')).filter((x) => /^[A-Z0-9 -]{1,12}$/.test(x)))];
  if (f.length) p.set('forms', f.join(','));
  p.set('dateRange', 'custom');
  p.set('startdt', isDate(since) ? since : day(-365));
  p.set('enddt', isDate(until) ? until : day(0));
  const data = await sec(cfg, url.toString(), { ttl: 900, tries: 4 }); // This index fails now and then, and works again within seconds
  if (!Array.isArray(data?.hits?.hits)) throw new UserError('SEC full-text search did not answer properly. Try again.');
  return {
    total: data.hits.total?.value ?? 0,
    results: data.hits.hits.slice(0, 25).map((h) => {
      const s = h._source || {};
      const [accession, file] = str(h._id).split(':');
      return { company: str(arr(s.display_names)[0]), form: s.form, filed: s.file_date, period: s.period_ending || null, document_type: s.file_type || null, url: accession && file ? archive(arr(s.ciks)[0], accession, file) : null };
    }),
  };
}

async function readFilingExcerpt(cfg, { url, phrase, length }) {
  const u = str(url);
  if (!/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/[\w./-]+$/.test(u) || u.includes('..')) throw new UserError('url must be a document under https://www.sec.gov/Archives/edgar/data/.');
  const size = clamp(length, 300, 8000, 1500);
  const words = str(phrase).trim().split(/\s+/).filter(Boolean);
  if (words.length > 15) throw new UserError('phrase must have 1 to 15 words.');
  const doc = await sec(cfg, u, { ttl: 2592000, as: 'text' });
  if (!words.length) {
    // Without a phrase, read from the beginning. Skip the header, which holds no visible text.
    const start = Math.max(0, doc.slice(0, 400000).search(/<body|<text>/i));
    const all = plain(doc.slice(start, start + size * 12).replace(/<[^>]*$/, '')).trim();
    return { found: true, url: u, text: all.length > size ? `${all.slice(0, size)}…` : all };
  }
  // Filings split words with tags and hard spaces, so allow those between words.
  const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|&nbsp;|&#160;|&#xa0;|<[^>]{0,400}>)+'), 'i');
  // Annual reports weigh several megabytes. Find the longest word first, then compare the phrase only around it.
  const w = [...words].sort((a, b) => b.length - a.length)[0];
  let at = -1;
  for (const form of new Set([w, w.toLowerCase(), w[0].toUpperCase() + w.slice(1).toLowerCase(), w.toUpperCase()])) {
    // Keep the earliest match among the ways to write the word.
    const upTo = at < 0 ? doc : doc.slice(0, at);
    for (let i = upTo.indexOf(form), n = 0; i >= 0 && n < 3000; i = upTo.indexOf(form, i + form.length), n++) {
      const a = Math.max(0, i - 1200);
      const m = doc.slice(a, i + 1200).search(pattern);
      if (m >= 0) { at = at < 0 ? a + m : Math.min(at, a + m); break; }
    }
  }
  if (at < 0) return { found: false, url: u };
  const before = plain(doc.slice(Math.max(0, at - size * 4), at).replace(/^[^<]*>/, ''));
  const after = plain(doc.slice(at, at + size * 8).replace(/<[^>]*$/, ''));
  return { found: true, url: u, text: `…${before.slice(-Math.round(size * 0.4))} ${after.slice(0, Math.round(size * 0.6))}…` };
}

// ---------------------------------------------------------------- FINRA short interest: public, no key
async function getShortInterest(cfg, { ticker }) {
  const symbol = symbolOf(ticker);
  const [root, share] = symbol.split('.');
  const body = JSON.stringify({
    fields: ['symbolCode', 'issueName', 'settlementDate', 'currentShortPositionQuantity', 'averageDailyVolumeQuantity', 'daysToCoverQuantity', 'changePercent'],
    limit: 60,
    dateRangeFilters: [{ fieldName: 'settlementDate', startDate: day(-200), endDate: day(0) }],
    // Sources write share classes in different ways: BRK.B, BRK/B, BRK B or BRKB.
    ...(share ? { domainFilters: [{ fieldName: 'symbolCode', values: ['.', '/', ' ', ''].map((x) => root + x + share) }] } : { compareFilters: [{ compareType: 'EQUAL', fieldName: 'symbolCode', fieldValue: symbol }] }),
  });
  let rows;
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch('https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest', { method: 'POST', body, headers: { 'content-type': 'application/json', accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    } catch {
      if (attempt < 1) continue;
      throw new UserError('FINRA did not answer in time. Try again.');
    }
    if (r.status === 204) { rows = []; break; }
    if (r.ok) { rows = await r.json(); break; }
    await r.body?.cancel();
    if (attempt < 1 && (r.status === 429 || r.status >= 500)) { await sleep(1200); continue; }
    throw new UserError(`FINRA answered with error ${r.status}. Try again later.`);
  }
  const periods = arr(rows).filter((x) => isDate(x.settlementDate)).sort((a, b) => (a.settlementDate < b.settlementDate ? 1 : -1)).slice(0, 8)
    .map((x) => ({ settlement_date: x.settlementDate, shares_short: value(x.currentShortPositionQuantity), average_daily_volume: value(x.averageDailyVolumeQuantity), days_to_cover: value(x.daysToCoverQuantity), change_pct: value(x.changePercent) }));
  return { ticker: symbol, name: periods.length ? str(arr(rows)[0]?.issueName) : null, periods, source: 'FINRA consolidated short interest, reported twice a month' };
}

// ---------------------------------------------------------------- daily files: House trades and market-wide insider purchases
async function daily(cfg, name, as) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try { r = await fetch(`${cfg.data}/${name}`, { headers: { accept: '*/*' }, signal: AbortSignal.timeout(20000) }); } catch { if (attempt < 1) continue; throw new UserError('The daily files did not answer in time. Try again.'); }
    if (r.ok) return as === 'json' ? r.json() : r.text();
    await r.body?.cancel();
    if (r.status === 404) throw new UserError('The daily files are not ready yet. They are written once a day.');
    if (attempt < 1) { await sleep(1000); continue; }
    throw new UserError(`The daily files answered with error ${r.status}. Try again later.`);
  }
}
const KIND = { P: 'purchase', S: 'sale', 'S*': 'partial sale', E: 'exchange' };
const OWNER = { ME: 'self', SP: 'spouse', JT: 'joint', DC: 'dependent child' };
function houseTrade(line) {
  const [ticker, traded, filed, kind, cls, low, high, owner, member, seat, party, report, note] = line.split('|');
  return { ticker, traded, filed, delay_days: Math.round((Date.parse(filed) - Date.parse(traded)) / 864e5), type: KIND[kind] || kind, asset: cls === 'OP' ? 'option' : 'stock', amount_low: value(low), amount_high: value(high), owner: OWNER[owner] || owner, member, seat, party: party || null, note: note || null, url: `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${report}.pdf` };
}

async function getCongressTrades(cfg, { ticker, member, days, limit }) {
  const max = clamp(limit, 1, 400, 100);
  const since = day(-clamp(days, 1, 1095, str(ticker) || str(member) ? 365 : 60));
  const who = str(member).trim().toLowerCase();
  const out = [];
  let total = 0;
  // The full file weighs a few megabytes. Look for the lines wanted without splitting the rest.
  const take = (line) => { if (line.split('|', 3)[2] >= since) { total++; if (out.length < 4000) out.push(line); } };
  // Both files are sorted by their first column, so the wanted lines are together.
  const block = (all, first, use) => {
    const mark = `\n${first}|`;
    for (let i = all.indexOf(mark); i >= 0;) {
      const end = all.indexOf('\n', i + 1);
      use(all.slice(i + 1, end < 0 ? undefined : end));
      if (end < 0 || !all.startsWith(mark, end)) break;
      i = end;
    }
  };
  if (str(ticker)) {
    block(await daily(cfg, 'congress.tsv', 'text'), symbolOf(ticker), (line) => { if (!who || line.toLowerCase().includes(who)) take(line); });
  } else if (who) {
    if (who.length < 3) throw new UserError('member needs at least 3 letters.');
    const [people, all] = await Promise.all([daily(cfg, 'congress-members.json', 'json'), daily(cfg, 'congress-by-member.tsv', 'text')]);
    const names = arr(people.names).filter((n) => n.toLowerCase().includes(who)).slice(0, 5);
    if (!names.length) throw new UserError(`No House member with stock trades matches "${str(member).slice(0, 60)}".`);
    for (const n of names) block(all, n, (line) => take(line.slice(n.length + 1)));
  } else {
    // This file is sorted by report date, newest first: stop as soon as there are enough.
    const all = await daily(cfg, 'congress-recent.tsv', 'text');
    for (let i = all.indexOf('\n') + 1; i > 0 && i < all.length && total <= max;) { const end = all.indexOf('\n', i); take(all.slice(i, end < 0 ? undefined : end)); i = end + 1; }
  }
  const at = (l) => l.split('|', 3);
  out.sort((a, b) => { const x = at(a); const y = at(b); return x[2] === y[2] ? (x[1] < y[1] ? 1 : -1) : x[2] < y[2] ? 1 : -1; });
  const more = total > max;
  return { since, ...(str(ticker) || who ? { total } : {}), more, trades: out.slice(0, max).map(houseTrade), note: 'U.S. House only, from the official reports of the Clerk, which give ranges instead of amounts. Members have up to 45 days to report. Paper reports are not included. Not for commercial use.' };
}

async function getMarketInsiderBuys(cfg, { limit }) {
  if (!cfg.scan) throw new UserError('The market scan is off. The owner can turn it on with MARKET_SCAN = yes.');
  const d = await market(cfg, 'report', { since: day(-WINDOW), limit: clamp(limit, 1, 100, 40) });
  return { window_days: WINDOW, ...d, note: 'Companies where several insiders bought their own stock within the window, or where the chief executive or financial officer bought at least $250,000. From every SEC Form 4, code P, which also covers private purchases. Trades under a plan, small monthly habits and 10% owners are left out. While forms_left is above zero, or from is recent, the picture is incomplete.' };
}

async function getCongressSummary(cfg, { limit }) {
  const { names, ...d } = await daily(cfg, 'congress-members.json', 'json');
  const n = clamp(limit, 1, 60, 30);
  return { ...d, most_bought: arr(d.most_bought).slice(0, n), members: arr(d.members).slice(0, n), note: 'U.S. House only. Amounts are the minimum of each reported range. Members who trade the most often do so through a manager.' };
}

// ---------------------------------------------------------------- insider buying across the market
const KEEP = 75;
const WINDOW = 60;
const FORMS_PER_VISIT = 16;
const BOSS = /chief exec|\bceo\b|chief fin|\bcfo\b|^president|(?:&|and) president/i;

/** Remembers which forms were read and the purchases found. Lives in the owner's own Cloudflare account. */
export class Market {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, forms TEXT, pos INTEGER, total INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS buys (id TEXT PRIMARY KEY, filed TEXT, cik INTEGER, ticker TEXT, company TEXT, owner TEXT, name TEXT, role TEXT, boss INTEGER, big INTEGER, plan INTEGER, shares REAL, usd REAL, before REAL, last TEXT, url TEXT)');
  }
  async fetch(request) {
    const { action, ...a } = await request.json();
    return Response.json(this[action](a));
  }
  /** What to do now: read the next forms, or ask for the list of a day. */
  next({ days, count }) {
    this.sql.exec('DELETE FROM days WHERE day < ?', days.at(-1));
    this.sql.exec('DELETE FROM buys WHERE filed < ?', days.at(-1));
    this.sql.exec("DELETE FROM days WHERE forms LIKE 'again %' AND CAST(substr(forms, 7) AS INTEGER) < ?", Date.now());
    const open = this.sql.exec('SELECT day, forms, pos FROM days WHERE pos < total ORDER BY day DESC LIMIT 1').toArray()[0];
    if (open) return { day: open.day, pos: open.pos, forms: JSON.parse(open.forms).slice(open.pos, open.pos + count) };
    const known = new Set(this.sql.exec('SELECT day FROM days').toArray().map((x) => x.day));
    return { list: days.find((d) => !known.has(d)) || null };
  }
  plan({ day: d, forms, again }) { this.sql.exec('INSERT OR REPLACE INTO days VALUES (?, ?, 0, ?)', d, forms ? JSON.stringify(forms) : again ? `again ${Date.now() + 72e5}` : '[]', forms?.length || 0); return {}; }
  done({ day: d, pos, buys }) {
    for (const b of buys) this.sql.exec('INSERT OR IGNORE INTO buys VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', b.id, b.filed, b.cik, b.ticker, b.company, b.owner, b.name, b.role, b.boss, b.big, b.plan, b.shares, b.usd, b.before, b.last, b.url);
    this.sql.exec('UPDATE days SET pos = ?, forms = CASE WHEN ? >= total THEN \'[]\' ELSE forms END WHERE day = ?', pos, pos, d);
    return {};
  }
  report({ since, limit }) {
    // One row per person. Small purchases repeated in three different months are a habit, not a decision.
    const people = `SELECT cik, owner, max(ticker) ticker, max(company) company, max(name) name, max(role) role, max(boss) boss, sum(usd) usd, sum(shares) shares, min(before) before, max(last) last, max(url) url
      FROM buys WHERE last >= ? AND big = 0 AND plan = 0 AND usd < 2e9 AND ticker GLOB '[A-Z]*' AND ticker NOT IN ('NONE', 'NA', 'N/A') GROUP BY cik, owner
      HAVING sum(usd) >= 20000 AND NOT (count(DISTINCT substr(last, 1, 7)) >= 3 AND max(usd) < 50000)`;
    const companies = this.sql.exec(`SELECT cik, max(ticker) ticker, max(company) company, count(*) buyers, max(boss) boss, sum(usd) usd, max(last) last FROM (${people}) GROUP BY cik
      HAVING (count(*) >= 2 AND sum(usd) >= 100000) OR (max(boss) = 1 AND sum(usd) >= 250000)
      ORDER BY (count(*) >= 3 AND sum(usd) >= 200000) DESC, count(*) DESC, sum(usd) DESC LIMIT ?`, since, limit).toArray();
    const rows = companies.length ? this.sql.exec(`SELECT * FROM (${people}) WHERE cik IN (${companies.map((c) => +c.cik).join(',')}) ORDER BY usd DESC`, since).toArray() : [];
    const seen = this.sql.exec('SELECT min(CASE WHEN total > 0 THEN day END) first, max(CASE WHEN total > 0 THEN day END) last, count(CASE WHEN total > 0 THEN 1 END) days, sum(pos) forms, sum(total - pos) pending FROM days').toArray()[0];
    return {
      from: seen.first, to: seen.last, days: seen.days, forms_read: seen.forms || 0, forms_left: seen.pending || 0,
      companies: companies.map((c) => ({
        ticker: c.ticker, cik: c.cik, company: c.company, buyers: c.buyers, boss: !!c.boss, usd: Math.round(c.usd), last: c.last,
        people: rows.filter((p) => p.cik === c.cik).slice(0, 6).map((p) => ({ name: p.name, role: p.role, usd: Math.round(p.usd), increase: p.before > 0 ? Math.round((p.shares / p.before) * 1000) / 1000 : null, last: p.last, url: p.url })),
      })),
    };
  }
}
const market = async (cfg, action, args) => (await cfg.market.get(cfg.market.idFromName('all')).fetch('https://market/', { method: 'POST', body: JSON.stringify({ action, ...args }) })).json();

/** The purchases of one Form 4, in one row, or null. */
function purchase(doc, path, filed) {
  if (!/<transactionCode>\s*P\s*</.test(doc)) return null;
  let shares = 0; let usd = 0; let before = null; let last = '';
  for (const [, x] of doc.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/g)) {
    const n = number(field(x, 'transactionShares')); const price = number(field(x, 'transactionPricePerShare'));
    if (field(x, 'transactionCode') !== 'P' || !n || !price) continue;
    const after = number(field(x, 'sharesOwnedFollowingTransaction'));
    shares += n; usd += n * price;
    if (after !== null) before = Math.min(before ?? Infinity, Math.max(0, after - n));
    const d = field(x, 'transactionDate').slice(0, 10); if (d > last) last = d;
  }
  if (!last) return null;
  const officer = yes(field(doc, 'isOfficer')); const director = yes(field(doc, 'isDirector'));
  const role = field(doc, 'officerTitle') || (director ? 'Director' : yes(field(doc, 'isTenPercentOwner')) ? '10% owner' : '');
  const id = path.split('/').pop().replace('.txt', '');
  return { id, filed, cik: +field(doc, 'issuerCik'), ticker: field(doc, 'issuerTradingSymbol').toUpperCase().slice(0, 12), company: field(doc, 'issuerName').slice(0, 80), owner: field(doc, 'rptOwnerCik'), name: field(doc, 'rptOwnerName').slice(0, 60), role: role.slice(0, 60), boss: BOSS.test(role) ? 1 : 0, big: !officer && !director ? 1 : 0, plan: yes(field(doc, 'aff10b5One')) ? 1 : 0, shares, usd, before, last, url: `https://www.sec.gov/Archives/${path.split('/').slice(0, 3).join('/')}/${id.replace(/-/g, '')}/${id}-index.htm` };
}

/** One short visit: a day's list or a few dozen forms. Everything is asked once, declared and within the SEC limit. */
async function scan(cfg) {
  const days = [];
  for (let i = 0; i > -KEEP; i--) { const d = day(i); const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w && w < 6) days.push(d); }
  const job = await market(cfg, 'next', { days, count: FORMS_PER_VISIT });
  if (job.list) {
    const d = job.list;
    const text = await sec(cfg, `https://www.sec.gov/Archives/edgar/daily-index/${d.slice(0, 4)}/QTR${Math.ceil(+d.slice(5, 7) / 3)}/form.${d.replace(/-/g, '')}.idx`, { ttl: 3600, as: 'text', missing: true });
    // Today's list comes out at night, so ask again later. A holiday never has one.
    const forms = text === null ? null : [...new Set(text.slice(Math.max(0, text.indexOf('\n4  '))).split(/\n(?!4  )/, 1)[0].match(/edgar\/data\/\d+\/[\d-]+\.txt/g) || [])];
    // The same form is listed under the company and under each person.
    const once = forms && [...new Map(forms.map((p) => [p.split('/').pop(), p])).values()];
    await market(cfg, 'plan', { day: d, forms: once, again: d >= day(-3) });
    return once ? `${d}: ${once.length} forms to read` : `${d}: no list`;
  }
  if (!job.forms?.length) return 'up to date';
  const buys = [];
  let failed = 0;
  await eachLimited(job.forms, 6, async (path) => {
    try { const b = purchase(await sec(cfg, `https://www.sec.gov/Archives/${path}`, { ttl: 60, as: 'text' }), path, job.day); if (b) buys.push(b); } catch (e) { if (!(e instanceof UserError)) throw e; failed++; }
  });
  // If the SEC is refusing, leave these forms for the next visit.
  if (failed > job.forms.length / 4) return 'later';
  await market(cfg, 'done', { day: job.day, pos: job.pos + job.forms.length, buys });
  return `${job.day}: ${job.forms.length} forms, ${buys.length} purchases`;
}
// ---------------------------------------------------------------- optional: Finnhub, with the owner's own free key
async function finnhub(cfg, path, params, ttl) {
  const url = new URL(`https://finnhub.io/api/v1/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      // The key travels in a header, so it never appears in an address or a log.
      r = await fetch(url, { headers: { 'x-finnhub-token': cfg.finnhub, accept: 'application/json' }, ...(attempt ? { cache: 'no-store' } : { cf: keep(ttl) }), signal: AbortSignal.timeout(15000) });
    } catch {
      if (attempt < 1) continue;
      throw new UserError('Finnhub did not answer in time. Try again.');
    }
    if (r.ok) return r.json();
    await r.body?.cancel();
    if (attempt < 1 && r.status >= 500) { await sleep(1000); continue; }
    if (r.status === 401) throw new UserError('Finnhub rejected the key. The owner should check FINNHUB_KEY.');
    if (r.status === 403) throw new UserError('That Finnhub data is not part of the free plan.');
    if (r.status === 429) throw new UserError('Finnhub allows 60 requests a minute. Wait a minute and try again.');
    throw new UserError(`Finnhub answered with error ${r.status}. Try again later.`);
  }
}
const symbolOf = (x) => { const t = str(x).trim().toUpperCase().replace('-', '.'); if (!/^[A-Z0-9.]{1,10}$/.test(t)) throw new UserError('ticker must look like IONQ or BRK.B.'); return t; };
const value = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(+x) ? null : +x);

async function getEarnings(cfg, { ticker }) {
  const symbol = symbolOf(ticker);
  const [past, calendar] = await Promise.all([
    finnhub(cfg, 'stock/earnings', { symbol }, 21600),
    finnhub(cfg, 'calendar/earnings', { symbol, from: day(0), to: day(120) }, 21600).catch((e) => { if (e instanceof UserError) return null; throw e; }),
  ]);
  const next = arr(calendar?.earningsCalendar).filter((x) => isDate(x.date) && x.date >= day(0)).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  const when = { bmo: 'before market open', amc: 'after market close', dmh: 'during market hours' };
  return {
    ticker: symbol,
    history: arr(past).filter((x) => isDate(x.period)).map((x) => ({ quarter_end: x.period, fiscal_year: value(x.year), fiscal_quarter: value(x.quarter), eps_actual: value(x.actual), eps_estimate: value(x.estimate), surprise_pct: value(x.surprisePercent) })).sort((a, b) => (a.quarter_end < b.quarter_end ? 1 : -1)),
    next: next ? { date: next.date, fiscal_year: value(next.year), fiscal_quarter: value(next.quarter), time: when[next.hour] || null, eps_estimate: value(next.epsEstimate), revenue_estimate: value(next.revenueEstimate) } : null,
    source: 'Finnhub. Earnings per share are usually adjusted (non-GAAP). quarter_end is the end of the calendar quarter, so it can fall after the report date when the fiscal year is different. Match by fiscal quarter.',
  };
}

async function getCompanyNews(cfg, { ticker, days, limit }) {
  const symbol = symbolOf(ticker);
  const news = await finnhub(cfg, 'company-news', { symbol, from: day(-clamp(days, 1, 30, 3)), to: day(0) }, 300);
  const seen = new Set();
  return {
    ticker: symbol,
    news: arr(news).filter((n) => n.headline && /^https:\/\//.test(str(n.url)) && !seen.has(n.headline) && seen.add(n.headline)).sort((a, b) => b.datetime - a.datetime).slice(0, clamp(limit, 1, 40, 15))
      .map((n) => ({ time: new Date(n.datetime * 1000).toISOString().slice(0, 19) + 'Z', source: str(n.source), headline: plain(n.headline).slice(0, 250), summary: plain(n.summary).slice(0, 300), url: n.url })),
  };
}

async function getAnalystRatings(cfg, { ticker }) {
  const symbol = symbolOf(ticker);
  const rows = await finnhub(cfg, 'stock/recommendation', { symbol }, 43200);
  return { ticker: symbol, months: arr(rows).filter((x) => isDate(x.period)).sort((a, b) => (a.period < b.period ? 1 : -1)).slice(0, 6).map((x) => ({ month: x.period.slice(0, 7), strong_buy: value(x.strongBuy), buy: value(x.buy), hold: value(x.hold), sell: value(x.sell), strong_sell: value(x.strongSell) })) };
}

// ---------------------------------------------------------------- tool list
const text = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const list = (description, extra) => ({ type: 'array', items: { type: 'string' }, description, ...extra });
const CIK = { type: ['integer', 'string'], description: 'SEC company number (CIK), for example 1824920' };

const TOOLS = [
  { name: 'find_company', title: 'Find a company', run: findCompany, required: ['ticker'],
    description: 'Looks up a U.S.-listed ticker in the SEC company list and returns the company name and its CIK, the number the other tools take.',
    properties: { ticker: text('Stock ticker, for example IONQ') } },
  { name: 'get_financial_facts', title: 'Get reported figures', run: getFinancialFacts, required: ['cik', 'concepts'],
    description: 'Returns figures a company reported to the SEC (XBRL), by accounting concept. Each row has the period, the latest value, and the first and last date it was filed. Cash flow figures are usually year to date.',
    properties: { cik: CIK, concepts: list('1 to 8 XBRL concept names, for example Revenues, NetIncomeLoss, StockholdersEquity or dei:EntityCommonStockSharesOutstanding', { minItems: 1, maxItems: 8 }), since: text('Earliest period end, YYYY-MM-DD. Default: about six and a half years ago') } },
  { name: 'list_filings', title: 'List filings', run: listFilings, required: ['cik'],
    description: 'Lists the documents a company filed with the SEC, newest first, with links, plus its exchange, industry and fiscal year end. For 8-K reports, items holds the event codes, such as 2.02 for results or 4.02 for figures that can no longer be relied on.',
    properties: { cik: CIK, forms: list('Form types to keep, for example 10-K, 10-Q, 8-K. Amendments are included'), limit: int('How many to return, 1 to 60. Default 20'), since: text('Earliest filing date, YYYY-MM-DD') } },
  { name: 'get_insider_trades', title: 'Get insider trades', run: getInsiderTrades, required: ['cik'],
    description: 'Returns share purchases and sales reported by a company\'s officers, directors and large owners (Form 4), with market totals and whether each sale followed a pre-arranged 10b5-1 plan. Reads 10 forms per call.',
    properties: { cik: CIK, days: int('How many days back, 1 to 730. Default 180'), skip: int('Forms already read, to continue where a previous call ended') } },
  { name: 'search_filing_text', title: 'Search inside filings', run: searchFilingText, required: ['query'],
    description: 'Finds SEC filings that contain exact phrases, through EDGAR full-text search (https://efts.sec.gov/LATEST/search-index). Returns up to 25 documents with links. Covers the last year unless dates are given.',
    properties: { query: text('Words or quoted phrases in English, for example "disclosure controls" "not effective"'), cik: { ...CIK, description: 'Optional: search only this company' }, forms: list('Optional form types, for example 10-K, 10-Q'), since: text('Earliest filing date, YYYY-MM-DD'), until: text('Latest filing date, YYYY-MM-DD') } },
  { name: 'read_filing_excerpt', title: 'Read an excerpt', run: readFilingExcerpt, required: ['url'],
    description: 'Returns the text around a phrase in one SEC filing, so it can be quoted from the source document. Without a phrase, returns the beginning, which suits an earnings press release.',
    properties: { url: text('Document link under https://www.sec.gov/Archives/edgar/data/'), phrase: text('Optional: 1 to 15 words that appear in the document'), length: int('Characters to return, 300 to 8000. Default 1500') } },
  { name: 'get_congress_trades', title: 'Get House stock trades', run: getCongressTrades,
    description: 'Returns stock trades reported by members of the U.S. House, newest report first, by ticker, by member or the latest of all. Read once a day from official reports.',
    properties: { ticker: text('Optional stock ticker, for example NVDA'), member: text('Optional member name or last name'), days: int('How many days back by report date, 1 to 1095. Default 365 with a filter, 60 without'), limit: int('How many trades, 1 to 400. Default 100') } },
  { name: 'get_congress_summary', title: 'Get a summary of House trading', run: getCongressSummary,
    description: 'Returns the stocks that the most U.S. House members bought in the last 60 days, and the members who trade the most, with purchases, sales and how late they report.',
    properties: { limit: int('How many stocks and members, 1 to 60. Default 30') } },
  { name: 'get_short_interest', title: 'Get short interest', run: getShortInterest, required: ['ticker'],
    description: 'Returns how many shares of a US stock are sold short, with days to cover and the change from the previous report, for the latest eight reports. Official FINRA data, published twice a month.',
    properties: { ticker: text('Stock ticker, for example IONQ') } },
];
const SCAN = [
  { name: 'get_market_insider_buys', title: 'Find insider buying across the market', run: getMarketInsiderBuys,
    description: 'Returns the companies of the whole U.S. market where several insiders bought their own stock within 60 days, with who, how much and links. Read from every SEC Form 4.',
    properties: { limit: int('How many companies, 1 to 100. Default 40') } },
];
const EXTRA = [
  { name: 'get_earnings', title: 'Get earnings against estimates', run: getEarnings, required: ['ticker'],
    description: 'Returns the last four quarters of earnings per share against the analyst estimate, and the next report date with its estimate, from Finnhub.',
    properties: { ticker: text('Stock ticker, for example IONQ') } },
  { name: 'get_company_news', title: 'Get company news', run: getCompanyNews, required: ['ticker'],
    description: 'Returns recent news headlines about a company with time, source and link, newest first, from Finnhub.',
    properties: { ticker: text('Stock ticker, for example IONQ'), days: int('How many days back, 1 to 30. Default 3'), limit: int('How many headlines, 1 to 40. Default 15') } },
  { name: 'get_analyst_ratings', title: 'Get analyst ratings', run: getAnalystRatings, required: ['ticker'],
    description: 'Returns how many analysts rated a stock buy, hold or sell in each of the last six months, from Finnhub.',
    properties: { ticker: text('Stock ticker, for example IONQ') } },
];
const toolsFor = (cfg) => [...TOOLS, ...(cfg.scan ? SCAN : []), ...(cfg.finnhub ? EXTRA : [])];
const listed = (cfg) => toolsFor(cfg).map(({ name, title, description, properties, required }) => ({
  name, title, description, inputSchema: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
  annotations: { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
}));

// ---------------------------------------------------------------- MCP over Streamable HTTP (stateless)
async function answer(cfg, m) {
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: m?.id ?? null, error: { code, message } });
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return fail(-32600, 'Invalid JSON-RPC message');
  if (typeof m.method !== 'string') return 'result' in m || 'error' in m ? null : fail(-32600, 'Invalid JSON-RPC message');
  if (m.id === undefined) return null; // notification
  const p = m.params || {};
  switch (m.method) {
    case 'initialize':
      return ok({
        protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0], capabilities: { tools: {} },
        serverInfo: { name: 'edgar-bridge-mcp', title: 'EDGAR Bridge', version: VERSION },
        instructions: 'Read-only access to public SEC EDGAR data. Most tools take a CIK, which find_company returns from a ticker.',
      });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: listed(cfg) });
    case 'tools/call': {
      const tool = toolsFor(cfg).find((t) => t.name === p.name);
      if (!tool) return fail(-32602, `Unknown tool: ${str(p.name).slice(0, 60)}`);
      try {
        return ok({ content: [{ type: 'text', text: JSON.stringify(await tool.run(cfg, p.arguments || {})) }] });
      } catch (e) {
        if (!(e instanceof UserError)) console.error(tool.name, e?.message);
        return ok({ isError: true, content: [{ type: 'text', text: e instanceof UserError ? e.message : 'The source sent an answer this server could not read. Try again, or try another company.' }] });
      }
    }
    default: return fail(-32601, 'Method not found');
  }
}

const json = (body, status = 200, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

/** Browsers send Origin. Accept known clients and this same host; anything else could be a page acting without the user knowing. */
function originOk(request, url) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const { hostname, host } = new URL(origin);
    return host === url.host || ['localhost', '127.0.0.1'].includes(hostname) || /(^|\.)(claude\.ai|claude\.com|anthropic\.com|chatgpt\.com|openai\.com)$/.test(hostname);
  } catch { return false; }
}

async function mcp(request, url, cfg) {
  if (!originOk(request, url)) return json({ error: 'Origin not allowed' }, 403);
  if (request.method !== 'POST') return json({ error: 'Send MCP messages with POST' }, 405, { allow: 'POST' });
  let body;
  try { body = JSON.parse(await request.text()); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }, 400); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.slice(0, 10).map((m) => answer(cfg, m)))).filter(Boolean);
    return out.length ? json(out) : json(null, 202);
  }
  const out = await answer(cfg, body);
  return out ? json(out) : json(null, 202);
}

// ---------------------------------------------------------------- setup page
const WORDS = {
  en: { good: 'Your bridge works', bad: 'Almost there', companies: 'Company list', figures: 'Reported figures', search: 'Search inside filings', short: 'Short interest', house: 'House trades', houses: (d, n) => `Updated on ${d}, ${n} members`, scan: 'Market insiders', scans: (n, d) => (n ? `${n} forms read, back to ${d}` : 'On. It starts within a minute'), shorts: (d, m) => `IonQ on ${d}: ${m} million shares`, equity: (d, v) => `IonQ's equity on ${d}: $${v} billion`, found: (n) => `${n} IonQ report${n === 1 ? '' : 's'} mention controls "not effective" in the last year`, number: (n) => `IonQ is number ${n}`, next: (d) => (d ? `Apple reports next on ${d}` : 'Connected'), email: ['CONTACT_EMAIL', 'Add your email as a variable. The SEC asks who is making requests.'], key: ['ACCESS_KEY', 'Add a key of 16 to 80 letters, numbers, - or _. Or set PUBLIC_MODE to yes to open it to everyone.'], where: 'Variables are in your Worker, under Settings → Variables and Secrets. Deploy again after changing them.', paste: 'Paste this address in Claude, or in any MCP client, when you add the connector:', copy: 'Copy', copied: 'Copied', secret: 'Keep it private: anyone who has it can use your bridge.', open: 'This server is open to everyone.', down: 'No answer' },
  es: { good: 'Tu puente funciona', bad: 'Falta un detalle', companies: 'Lista de empresas', figures: 'Cifras reportadas', search: 'Búsqueda en documentos', short: 'Ventas en corto', house: 'Congreso', houses: (d, n) => `Actualizado el ${d}, ${n} congresistas`, scan: 'Directivos del mercado', scans: (n, d) => (n ? `${n} formatos leídos, desde el ${d}` : 'Encendido. Empieza en un minuto'), shorts: (d, m) => `IonQ al ${d}: ${m} millones de acciones`, equity: (d, v) => `Capital de IonQ al ${d}: $${v} mil millones`, found: (n) => `${n} ${n === 1 ? 'reporte' : 'reportes'} de IonQ ${n === 1 ? 'menciona' : 'mencionan'} controles "no efectivos" en el último año`, number: (n) => `IonQ es la número ${n}`, next: (d) => (d ? `Apple reporta el ${d}` : 'Conectado'), email: ['CONTACT_EMAIL', 'Agrega tu correo como variable. La SEC pide saber quién consulta.'], key: ['ACCESS_KEY', 'Agrega una clave de 16 a 80 letras, números, - o _. O pon PUBLIC_MODE en yes para abrirlo a todos.'], where: 'Las variables están en tu Worker, en Settings → Variables and Secrets. Vuelve a desplegar después de cambiarlas.', paste: 'Pega esta dirección en Claude, o en otro cliente MCP, al agregar el conector:', copy: 'Copiar', copied: 'Copiada', secret: 'No la compartas: quien la tenga puede usar tu puente.', open: 'Este servidor está abierto a todos.', down: 'Sin respuesta' },
};

async function setupPage(request, url, cfg, path) {
  const lang = /^es\b/i.test(str(request.headers.get('accept-language'))) ? 'es' : 'en';
  const w = WORDS[lang];
  const esc = (x) => str(x).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const rows = [];
  const missing = !cfg.emailOk || (!cfg.open && !cfg.keyOk);
  if (!cfg.emailOk) rows.push([w.email[0], false, w.email[1]]);
  if (!cfg.open && !cfg.keyOk) rows.push([w.key[0], false, w.key[1]]);
  // On a public server the checks run only on request, so opening the page costs the SEC nothing.
  if (!missing && (!cfg.open || url.searchParams.has('check'))) {
    const test = async (name, run) => { try { rows.push([name, true, await run()]); } catch (e) { rows.push([name, false, e instanceof UserError ? e.message : w.down]); } };
    await test(w.companies, async () => w.number((await findCompany(cfg, { ticker: 'IONQ' })).cik));
    await test(w.figures, async () => { const r = (await getFinancialFacts(cfg, { cik: 1824920, concepts: ['StockholdersEquity'] })).facts.StockholdersEquity.rows.at(-1); return w.equity(r[1], (r[2] / 1e9).toFixed(2)); });
    await test(w.search, async () => w.found((await searchFilingText(cfg, { query: '"disclosure controls" "not effective"', cik: 1824920, forms: ['10-K', '10-Q'] })).total));
    await test(w.short, async () => { const p = (await getShortInterest(cfg, { ticker: 'IONQ' })).periods[0]; if (!p) throw new UserError(w.down); return w.shorts(p.settlement_date, (p.shares_short / 1e6).toFixed(1)); });
    await test(w.house, async () => { const d = await daily(cfg, 'congress-members.json', 'json'); return w.houses(d.updated, arr(d.names).length); });
    if (cfg.scan) await test(w.scan, async () => { const d = await market(cfg, 'report', { since: day(-WINDOW), limit: 1 }); return w.scans(d.forms_read, d.from); });
    if (cfg.finnhub) await test('Finnhub', async () => w.next((await getEarnings(cfg, { ticker: 'AAPL' })).next?.date));
  }
  const good = !missing && rows.every((r) => r[1]);
  const page = `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>EDGAR Bridge</title><style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;max-width:640px;margin:8vh auto;padding:0 20px}h1{font-size:30px;line-height:1.15}li{margin:10px 0}code{display:block;overflow-wrap:anywhere;padding:14px;border:1px solid;border-radius:10px;font-size:15px;margin:10px 0}button{font:inherit;min-height:44px;padding:6px 18px;border-radius:99px;border:2px solid;background:none;color:inherit;cursor:pointer}</style><h1>${good ? w.good : w.bad}</h1><ul>${rows.map(([n, ok, d]) => `<li>${ok ? '✅' : '❌'} <b>${esc(n)}:</b> ${esc(d)}</li>`).join('')}</ul>${missing ? `<p>${w.where}</p>` : `<p>${w.paste}</p><code id="a">${esc(`${url.origin}${path}/mcp`)}</code><button onclick="navigator.clipboard.writeText(document.getElementById('a').textContent).then(()=>this.textContent='${w.copied}')">${w.copy}</button><p>${cfg.open ? w.open : w.secret}</p>`}</html>`;
  return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cfg = settings(env || {});
    const path = url.pathname.replace(/\/+$/, '');
    const home = cfg.open ? '' : `/${cfg.key}`;
    const ready = cfg.open || cfg.keyOk;
    if (ready && path === `${home}/mcp`) return mcp(request, url, cfg);
    if (request.method === 'GET' && ready && path === home) return setupPage(request, url, cfg, home);
    // Before it is configured, the root explains what is missing. After that, it says nothing.
    if (request.method === 'GET' && path === '' && !ready) return setupPage(request, url, cfg, '');
    return new Response('Nothing here.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
  async scheduled(event, env) {
    const cfg = settings(env || {});
    if (!cfg.scan || !cfg.emailOk) return;
    try { console.log(await scan(cfg)); } catch (e) { console.warn('scan:', e?.message); }
  },
};
