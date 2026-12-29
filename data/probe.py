import gzip, re, html, urllib.request, urllib.error
for u in ['https://www.sec.gov/Archives/edgar/data/1824920/000119312526449829/ionq-20260930.htm', 'https://www.sec.gov/files/company_tickers.json']:
    try:
        urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'Etrousseller24 edgar-bridge-mcp Etrousseller24@users.noreply.github.com', 'Accept-Encoding': 'gzip, deflate', 'Host': 'www.sec.gov'}), timeout=30); print('ok')
    except urllib.error.HTTPError as e:
        b = gzip.decompress(e.read()).decode('utf8', 'replace')
        print(e.code, dict(e.headers).get('Server'), html.unescape(' '.join(re.sub(r'<(script|style).*?</\1>|<[^>]+>', ' ', b, flags=re.S).split()))[:1500])
