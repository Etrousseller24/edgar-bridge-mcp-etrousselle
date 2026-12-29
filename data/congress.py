# EDGAR Bridge, daily public data. Author: E.Trousselle. MIT License.
"""Stock trades of the U.S. House, read from the official reports of the Clerk of the House.

Each report is a PDF. Only typed reports can be read: scanned paper ones are counted, never guessed.
By law these reports may not be used for commercial purposes (5 U.S.C. 13107(c))."""
import datetime as dt
import io
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from statistics import median

from common import Pace, clean, get, load, save

SITE = 'https://disclosures-clerk.house.gov/public_disc'
PEOPLE = 'https://unitedstates.github.io/congress-legislators/legislators-current.json'
PACE = Pace(4)
READER = 1  # Raise it when the reading rules change: every report is read again.
BANDS = {1: 1000, 1001: 15000, 15001: 50000, 50001: 100000, 100001: 250000, 250001: 500000, 500001: 1000000, 1000001: 5000000, 5000001: 25000000, 25000001: 50000000, 50000001: None, 1000000: None, 50000000: None}
ROW = re.compile(r'^(?P<asset>.*?)\s*(?<![A-Za-z])(?P<kind>[PSE])(?P<part>\s*\(partial\))?\s+(?P<traded>\d{1,2}/\d{1,2}/\d{4})\s+(?P<told>\d{1,2}/\d{1,2}/\d{4})\s+(?P<amount>(?:Spouse/DC\s+)?(?:Over\s+)?\$[\d,]+)(?P<rest>.*)$')
STATUS = re.compile(r'^F\w*\s*S\w*\s*:\s*(\w*)')
NOTE = re.compile(r'^D\w*\s*:\s*(.+)')
SKIP = re.compile(r'^(ID\s+Owner|Type\s+Date|Type$|\$200\?|Date\s+Gains|Gains\s*>|Filing ID|Clerk of the House|\*\s*For the|Yes\s+No|[A-Z]\s*[A-Z]?\s*:\s|S\w*\s*O\w*\s*:|L\w*\s*:|C\w*\s*:)')
TICKER = re.compile(r'\(\s*([A-Z][A-Z0-9]{0,5}(?:[./-][A-Z]{1,2})?)\s*\)')
CLASS = re.compile(r'\[\s*([A-Z0-9]{2})\s*\]')


def iso(date):
    m, d, y = (int(x) for x in date.split('/'))
    return dt.date(y, m, d).isoformat()


def parse(text):
    """Turns the text of one report into trades."""
    lines = [' '.join(x.replace('\x00', '').split()) for x in text.split('\n')]
    trades, current = [], None
    for line in filter(None, lines):
        m = ROW.match(line)
        if m:
            current = {'asset': [m['asset']], 'kind': m['kind'] + ('*' if m['part'] else ''), 'traded': m['traded'], 'amount': m['amount'], 'status': '', 'note': '', 'open': True}
            trades.append(current)
        elif current:
            s, n = STATUS.match(line), NOTE.match(line)
            if s:
                current['status'], current['open'] = s[1], False
            elif n and not current['open']:
                current['note'] = n[1]
            elif SKIP.match(line):
                continue
            elif current['open']:
                current['asset'].append(re.sub(r'\s*\$[\d,]+\s*$', '', line))
    out = []
    for t in trades:
        asset = re.sub(r'^\d{6,}\s+', '', ' '.join(t['asset']).strip())
        owner = re.match(r'^(SP|JT|DC)\s+', asset)
        asset = asset[owner.end():] if owner else asset
        kinds, tickers = CLASS.findall(asset), TICKER.findall(asset)
        low = int(re.sub(r'\D', '', t['amount']))
        try:
            traded = iso(t['traded'])
        except ValueError:
            traded = None
        out.append({'ticker': tickers[-1].replace('/', '.').replace('-', '.') if tickers else '', 'class': kinds[-1] if kinds else '', 'asset': clean(asset, 90), 'owner': owner[1] if owner else 'ME', 'kind': t['kind'], 'traded': traded, 'low': low, 'status': t['status'], 'note': clean(t['note'], 110)})
    return out


def read_pdf(data):
    import pdfplumber
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        return '\n'.join(page.extract_text() or '' for page in pdf.pages)


def index(year):
    with zipfile.ZipFile(io.BytesIO(get(f'{SITE}/financial-pdfs/{year}FD.zip', PACE))) as z:
        root = ET.fromstring(z.read(next(n for n in z.namelist() if n.lower().endswith('.xml'))))
    for m in root.iter('Member'):
        v = lambda k: (m.findtext(k) or '').strip()
        if v('FilingType') == 'P' and v('DocID') and v('FilingDate'):
            yield {'doc': v('DocID'), 'year': year, 'filed': iso(v('FilingDate')), 'name': clean(f"{v('First')} {v('Last')} {v('Suffix')}"), 'last': v('Last'), 'seat': v('StateDst')}


def parties():
    """Party by seat and last name, from the public list of legislators. Former members stay blank."""
    try:
        people = json.loads(get(PEOPLE, PACE))
    except Exception as e:
        print('No party list:', e)
        return {}
    out, names = {}, defaultdict(set)
    for p in people:
        t = p['terms'][-1]
        names[f"{t['state']} {p['name']['last'].lower()}"].add(t.get('party', '')[:1])
        if t['type'] == 'rep':
            out[f"{t['state']}{int(t.get('district') or 0):02d}"] = (p['name']['last'].lower(), t.get('party', '')[:1])
    # Districts change and some members move to the Senate: then the state and last name are enough if only one party fits.
    return {**out, **{k: ('', v.pop()) for k, v in names.items() if len(v) == 1}}


def party(t, seats):
    last, by_seat = t['last'].lower(), seats.get(t['seat'], ('', ''))
    return by_seat[1] if by_seat[0] and by_seat[0] == last else seats.get(f"{t['seat'][:2]} {last}", ('', ''))[1]


def main():
    today = dt.date.today()
    saved = load('congress-docs.json', {})
    docs, trades = (saved['docs'], load('congress-all.json', [])) if saved.get('reader') == READER else ({}, [])
    budget = time.monotonic() + 60 * float(os.environ.get('CONGRESS_MINUTES', 45))
    todo = [f for y in range(today.year, today.year - 3, -1) for f in index(y) if f['doc'] not in docs]
    todo.sort(key=lambda f: f['filed'], reverse=True)
    print(f'{len(docs)} reports known, {len(todo)} new')

    def work(f):
        if time.monotonic() > budget:
            return f, None, None
        try:
            data = get(f"{SITE}/ptr-pdfs/{f['year']}/{f['doc']}.pdf", PACE)
            text = read_pdf(data)
        except Exception as e:
            return f, 'error', str(e)[:80]
        rows = parse(text)
        return f, ('read' if rows else 'scanned' if len(text.strip()) < 200 else 'empty'), (rows, text)

    fresh, problems = [], Counter()
    with ThreadPoolExecutor(4) as pool:
        for f, state, body in pool.map(work, todo):
            if state is None:
                continue
            problems[state] += 1
            if state == 'error':
                print('error', f['doc'], body)
                continue
            docs[f['doc']] = [f['filed'], state, len(body[0])]
            if os.environ.get('DEBUG') and len(docs) in (3, 40):
                print(f['doc'], f['name'], body[1][:2500])
            if state == 'empty':
                print('empty', f['doc'], repr(body[1][:300]))
            fresh += [{**t, 'filed': f['filed'], 'name': f['name'], 'seat': f['seat'], 'last': f['last'], 'doc': f"{f['year']}/{f['doc']}"} for t in body[0]]
    if os.environ.get('DEBUG'):
        for t in fresh[::max(1, len(fresh) // 40)]:
            print(t)
    print('new reports:', dict(problems), 'trades:', len(fresh))
    trades = settle(trades + fresh, today)
    finish(trades, docs, today)


def settle(trades, today):
    """Removes impossible dates and repeats: an amended report lists again what an earlier one said."""
    first = (today - dt.timedelta(days=3 * 366)).isoformat()
    kept, seen = [], defaultdict(list)
    for t in sorted(trades, key=lambda t: (t['filed'], t['doc'])):
        if not t['traded'] or t['traded'] > t['filed'] or t['filed'] < first or t['low'] not in BANDS:
            continue
        key = (t['last'], t['seat'][:2], t['ticker'] or t['asset'], t['kind'], t['traded'], t['owner'], t['low'])
        earlier = [d for d in seen[key] if d != t['doc']]
        if earlier and t['status'][:1] in 'AD':
            if t['status'][:1] == 'D':
                kept = [k for k in kept if not (k['doc'] in earlier and (k['last'], k['seat'][:2], k['ticker'] or k['asset'], k['kind'], k['traded'], k['owner'], k['low']) == key)]
            continue
        if t['status'][:1] == 'D':
            continue
        seen[key].append(t['doc'])
        kept.append(t)
    return kept


def tidy(name):
    """The index mixes courtesy titles with the first name: 'Lucia Kay Ms McBath'."""
    return ' '.join(re.sub(r'\b(Mr|Mrs|Ms|Dr|Hon)\b\.?', ' ', name).split())


def company(asset):
    return re.sub(r'\s*[-–]?\s*(Class [A-Z]\s+)?(Common|Ordinary|Capital)\s+(Stock|Shares?)\b.*$', '', re.sub(r'\s*\(.*$', '', asset), flags=re.I)[:60]


def finish(trades, docs, today):
    for t in trades:
        t['name'] = tidy(t['name'])
    seats = parties()
    line = lambda t: '|'.join([t['ticker'], t['traded'], t['filed'], t['kind'], t['class'], str(t['low']), str(BANDS[t['low']] or ''), t['owner'], t['name'], t['seat'], party(t, seats), t['doc'], t['note']])
    stocks = [t for t in trades if t['ticker'] and t['class'] in ('ST', 'OP')]
    head = 'ticker|traded|filed|kind|class|low|high|owner|member|seat|party|report|note'
    save('congress.tsv', head + '\n' + '\n'.join(line(t) for t in sorted(stocks, key=lambda t: (t['ticker'], [-ord(c) for c in t['filed']]))) + '\n')
    save('congress-by-member.tsv', 'member|' + head + '\n' + '\n'.join(t['name'] + '|' + line(t) for t in sorted(stocks, key=lambda t: (t['name'], [-ord(c) for c in t['filed']]))) + '\n')
    since = (today - dt.timedelta(days=60)).isoformat()
    recent = sorted((t for t in stocks if t['filed'] >= since), key=lambda t: (t['filed'], t['traded']), reverse=True)
    save('congress-recent.tsv', head + '\n' + '\n'.join(line(t) for t in recent[:4000]) + '\n')
    year = (today - dt.timedelta(days=365)).isoformat()
    groups = defaultdict(list)
    for t in stocks:
        if t['filed'] >= year:
            groups[(t['name'], t['seat'])].append(t)
    days = lambda t: (dt.date.fromisoformat(t['filed']) - dt.date.fromisoformat(t['traded'])).days
    members = [{'member': n, 'seat': s, 'party': line(g[0]).split('|')[10], 'buys': sum(t['kind'] == 'P' for t in g), 'sells': sum(t['kind'][0] == 'S' for t in g), 'tickers': len({t['ticker'] for t in g}), 'low_total': sum(t['low'] for t in g if t['kind'] == 'P'), 'median_delay_days': median(map(days, g)), 'late_share': round(sum(days(t) > 45 for t in g) / len(g), 3), 'last_filed': max(t['filed'] for t in g)} for (n, s), g in groups.items()]
    states = Counter(d[1] for d in docs.values())
    stocks_now = defaultdict(list)
    for t in recent:
        # Some members report years late. Those trades say nothing about today.
        if t['class'] == 'ST' and days(t) <= 90:
            stocks_now[t['ticker']].append(t)
    top = []
    for ticker, g in stocks_now.items():
        buys, sells = [t for t in g if t['kind'] == 'P'], [t for t in g if t['kind'][0] == 'S']
        who = lambda L: len({(t['last'], t['seat']) for t in L})
        latest = {}
        for t in sorted(buys + sells, key=lambda t: t['filed']):
            latest[(t['name'], t['kind'][0])] = {'member': t['name'], 'party': line(t).split('|')[10], 'seat': t['seat'], 'type': 'purchase' if t['kind'] == 'P' else 'sale', 'low': t['low'], 'high': BANDS[t['low']], 'traded': t['traded'], 'filed': t['filed'], 'report': t['doc']}
        top.append({'ticker': ticker, 'asset': company(g[0]['asset']), 'buyers': who(buys), 'sellers': who(sells), 'buy_low': sum(t['low'] for t in buys), 'sell_low': sum(t['low'] for t in sells), 'last_filed': max(t['filed'] for t in g), 'latest': sorted(latest.values(), key=lambda x: (x['type'] != 'purchase', -x['low']))[:8]})
    top = sorted([t for t in top if t['buyers'] >= 2 or t['buy_low'] >= 100000], key=lambda t: (-t['buyers'], -t['buy_low']))[:60]
    save('congress-members.json', {'updated': today.isoformat(), 'names': sorted({t['name'] for t in stocks}), 'members': sorted(members, key=lambda m: -m['buys'] - m['sells']), 'window_days': 60, 'most_bought': top, 'reports': dict(states), 'source': 'Clerk of the U.S. House of Representatives'})
    save('congress-docs.json', {'reader': READER, 'docs': docs})
    save('congress-all.json', trades)
    print('stock trades:', len(stocks), 'recent:', len(recent), 'members:', len(members), 'reports:', dict(states))
    print('classes without use:', Counter(t['class'] or 'none' for t in trades if t not in stocks[:0] and not (t['ticker'] and t['class'] in ('ST', 'OP'))).most_common(8))


if __name__ == '__main__':
    sys.exit(main())
