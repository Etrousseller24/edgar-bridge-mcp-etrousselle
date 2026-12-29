# EDGAR Bridge, daily public data. Author: E.Trousselle. MIT License.
"""Market purchases by insiders of every U.S. company, read from each day's Form 4 filings at the SEC."""
import datetime as dt
import io
import os
import re
import sys
import time
import zipfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from html import unescape

from common import Pace, clean, get, load, save

SEC = 'https://www.sec.gov/Archives'
SETS = 'https://www.sec.gov/files/structureddata/data/insider-transactions-data-sets'
PACE = Pace(8)
KEEP_DAYS, WINDOW = 90, 60
LISTED = re.compile(r'^4\s{2,}.+?\s{2,}\d+\s+\d{4}-?\d{2}-?\d{2}\s+(edgar/data/\d+/([\d-]+)\.txt)\s*$')


def tag(xml, name):
    m = re.search(rf'<{name}(?:\s[^>]*)?>(.*?)</{name}>', xml, re.S)
    return clean(unescape(re.sub(r'<[^>]+>', ' ', m[1]))) if m else ''


def number(text):
    try:
        return float(text.replace(',', '').replace('$', ''))
    except ValueError:
        return None


def yes(text):
    return text.lower() in ('1', 'true')


def read_form(text, path, filed):
    """Returns the market purchases of one Form 4, or None."""
    if not re.search(r'<transactionCode>\s*P\s*</transactionCode>', text):
        return None
    issuer = tag(text, 'issuer')
    people = re.findall(r'<reportingOwner>(.*?)</reportingOwner>', text, re.S)
    if not issuer or not people:
        return None
    shares = usd = 0.0
    before, dates = None, []
    for row in re.findall(r'<nonDerivativeTransaction>(.*?)</nonDerivativeTransaction>', text, re.S):
        if tag(row, 'transactionCode') != 'P':
            continue
        n, price, after = number(tag(row, 'transactionShares')), number(tag(row, 'transactionPricePerShare')), number(tag(row, 'sharesOwnedFollowingTransaction'))
        if not n or not price:
            continue
        shares, usd = shares + n, usd + n * price
        dates.append(tag(row, 'transactionDate')[:10])
        if after is not None:
            before = max(0, after - n) if before is None else min(before, max(0, after - n))
    if not dates:
        return None
    p = people[0]
    role = tag(p, 'officerTitle') or ('Director' if yes(tag(p, 'isDirector')) else '10% owner' if yes(tag(p, 'isTenPercentOwner')) else '')
    accession = path.split('/')[-1][:-4]
    return {'cik': tag(text, 'issuerCik').lstrip('0'), 'ticker': tag(text, 'issuerTradingSymbol').upper()[:12], 'company': tag(text, 'issuerName')[:80], 'owner': tag(p, 'rptOwnerCik').lstrip('0'), 'name': tag(p, 'rptOwnerName')[:60], 'role': role[:60], 'big': yes(tag(p, 'isTenPercentOwner')) and not yes(tag(p, 'isDirector')) and not yes(tag(p, 'isOfficer')), 'first': min(dates), 'last': max(dates), 'filed': filed, 'shares': round(shares), 'usd': round(usd), 'before': before, 'plan': yes(tag(text, 'aff10b5One')), 'url': f"{SEC}/edgar/data/{path.split('/')[2]}/{accession.replace('-', '')}/{accession}-index.htm"}


def day_list(day):
    raw = get(f'{SEC}/edgar/daily-index/{day.year}/QTR{(day.month + 2) // 3}/form.{day:%Y%m%d}.idx', PACE, missing_ok=True)
    if raw is None:
        return None
    found = {}
    for line in raw.decode('latin-1').split('\n'):
        m = LISTED.match(line)
        if m:
            found[m[2]] = m[1]
    return list(found.values())


def habits(today):
    """Months in which each insider traded the same company in three straight years: those trades are routine."""
    quarter = f'{today.year}Q{(today.month + 2) // 3}'
    old = load('insiders-habits.json', {})
    if old.get('quarter') == quarter:
        return set(old['habits'])
    years = defaultdict(set)
    for y in range(today.year - 4, today.year + 1):
        for q in range(1, 5):
            if (y, q) >= (today.year, (today.month + 2) // 3):
                continue
            raw = get(f'{SETS}/{y}q{q}_form345.zip', PACE, missing_ok=True)
            if raw is None:
                print('no quarterly set', y, q)
                continue
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                def rows(name):
                    lines = io.TextIOWrapper(z.open(name), encoding='utf-8', errors='replace')
                    head = next(lines).rstrip('\n').split('\t')
                    for line in lines:
                        yield dict(zip(head, line.rstrip('\n').split('\t')))
                issuer = {r['ACCESSION_NUMBER']: r['ISSUERCIK'].lstrip('0') for r in rows('SUBMISSION.tsv')}
                owner = {r['ACCESSION_NUMBER']: r['RPTOWNERCIK'].lstrip('0') for r in rows('REPORTINGOWNER.tsv')}
                for r in rows('NONDERIV_TRANS.tsv'):
                    if r.get('TRANS_CODE') in ('P', 'S'):
                        when = dt.datetime.strptime(r['TRANS_DATE'].title(), '%d-%b-%Y')
                        a = r['ACCESSION_NUMBER']
                        years[f'{owner.get(a)}|{issuer.get(a)}|{when.month}'].add(when.year)
    out = [f'{k}|{y}' for k, v in years.items() for y in range(today.year, today.year + 2) if {y - 1, y - 2, y - 3} <= v or (y == today.year + 1 and {y - 2, y - 3, y - 4} <= v and today.month < 12)]
    if out:
        save('insiders-habits.json', {'quarter': quarter, 'habits': out})
    print('routine patterns:', len(out))
    return set(out)


BOSS = re.compile(r'chief exec|\bceo\b|chief fin|\bcfo\b|^president|& president|and president', re.I)


def gather(buys, routine, today):
    """Groups purchases by company and finds how many different people bought within 60 days."""
    companies = defaultdict(list)
    for b in buys:
        if re.fullmatch(r'[A-Z][A-Z0-9.\-/]{0,6}', b['ticker']) and b['ticker'] not in ('NONE', 'NA', 'N/A') and 0 < b['usd'] < 2e9:
            companies[b['cik']].append(b)
    out = []
    for cik, L in companies.items():
        people = {}
        for b in sorted(L, key=lambda b: b['filed']):
            month = int(b['last'][5:7])
            p = people.setdefault(b['owner'], {'name': b['name'], 'role': b['role'], 'big': b['big'], 'usd': 0, 'shares': 0, 'before': None, 'dates': [], 'plan': True, 'routine': True, 'url': b['url']})
            p['usd'] += b['usd']
            p['shares'] += b['shares']
            p['before'] = b['before'] if p['before'] is None else p['before']
            p['dates'] += [b['first'], b['last']]
            p['plan'] &= b['plan']
            p['routine'] &= f"{b['owner']}|{cik}|{month}|{b['last'][:4]}" in routine
            p['role'], p['url'] = b['role'] or p['role'], b['url']
        real = [p for p in people.values() if not p['big'] and not p['plan'] and not p['routine'] and p['usd'] >= 20000]
        best = []
        for start in {d for p in real for d in p['dates']}:
            end = (dt.date.fromisoformat(start) + dt.timedelta(days=WINDOW)).isoformat()
            group = [p for p in real if any(start <= d <= end for d in p['dates'])]
            if (len(group), sum(p['usd'] for p in group)) > (len(best), sum(p['usd'] for p in best)):
                best = group
        total, boss = sum(p['usd'] for p in best), any(BOSS.search(p['role']) for p in best)
        if not (len(best) >= 2 and total >= 1e5 or boss and total >= 2.5e5):
            continue
        out.append({'ticker': L[-1]['ticker'], 'cik': int(cik), 'company': L[-1]['company'], 'buyers': len(best), 'boss': boss, 'usd': total, 'last': max(d for p in best for d in p['dates']), 'strength': 3 if len(best) >= 3 and total >= 2e5 else 2 if len(best) >= 3 or boss and len(best) >= 2 else 1,
                    'people': [{'name': p['name'], 'role': p['role'], 'usd': p['usd'], 'shares': p['shares'], 'increase': round(p['shares'] / p['before'], 3) if p['before'] else None, 'last': max(p['dates']), 'url': p['url']} for p in sorted(best, key=lambda p: -p['usd'])[:6]]})
    return sorted(out, key=lambda c: (-c['strength'], -c['buyers'], -c['usd']))


def main():
    today = dt.date.today()
    start = today - dt.timedelta(days=KEEP_DAYS)
    done, buys = load('insiders-days.json', {}), load('insiders-buys.json', [])
    end = time.monotonic() + 60 * float(os.environ.get('INSIDER_MINUTES', 60))
    day = today
    while day >= start and time.monotonic() < end:
        key = day.isoformat()
        # The latest three days are read again: the SEC can complete a day later.
        if day.weekday() < 5 and (key not in done or (today - day).days <= 3 and done[key] == 0):
            paths = day_list(day)
            if paths:
                known = {b['url'] for b in buys}

                def work(path):
                    if time.monotonic() > end + 60:
                        return 'late'
                    try:
                        return read_form(get(f'{SEC}/{path}', PACE).decode('utf-8', 'replace'), path, key)
                    except Exception as e:
                        return e
                with ThreadPoolExecutor(8) as pool:
                    results = list(pool.map(work, paths))
                bad = [r for r in results if isinstance(r, Exception) or r == 'late']
                got = [r for r in results if isinstance(r, dict) and r['url'] not in known]
                print(key, 'forms:', len(paths), 'with purchases:', len(got), 'unread:', len(bad), bad[:1])
                if len(bad) <= len(paths) * 0.02:
                    buys += got
                    done[key] = len(paths)
            elif day < today:
                done[key] = 0
        day -= dt.timedelta(days=1)
    first = start.isoformat()
    buys = [b for b in buys if b['filed'] >= first]
    done = {k: v for k, v in done.items() if k >= first}
    companies = gather(buys, habits(today), today)
    covered = [k for k, v in done.items() if v]
    save('insiders.json', {'updated': today.isoformat(), 'from': min(covered, default=None), 'to': max(covered, default=None), 'days': len(covered), 'forms': sum(done.values()), 'window_days': WINDOW, 'companies': companies[:200], 'source': 'SEC Form 4, code P (market or private purchases)'})
    save('insiders-days.json', done)
    save('insiders-buys.json', buys)
    print('days:', len(covered), 'forms:', sum(done.values()), 'purchases:', len(buys), 'companies with a signal:', len(companies))
    for c in companies[:12]:
        print(c['ticker'], c['company'][:30], c['buyers'], c['usd'], c['last'], [p['role'][:20] for p in c['people']][:3])


if __name__ == '__main__':
    sys.exit(main())
