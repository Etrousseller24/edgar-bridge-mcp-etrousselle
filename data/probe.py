import gzip, urllib.request, urllib.error
U = ['https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261228.idx', 'https://www.sec.gov/files/structureddata/data/insider-transactions-data-sets/2026q3_form345.zip', 'https://www.sec.gov/data-research/sec-markets-data/insider-transactions-data-sets', 'https://www.sec.gov/Archives/edgar/data/1824920/000119312526449829/ionq-20260930.htm', 'https://data.sec.gov/submissions/CIK0001824920.json', 'https://www.sec.gov/files/company_tickers.json']
A = ['edgar-bridge-mcp data job Etrousseller24@users.noreply.github.com', 'edgar-bridge-mcp/0.4.0 (233819348+Etrousseller24@users.noreply.github.com)', 'E.Trousselle github.com/Etrousseller24/edgar-bridge-mcp-etrousselle']
for u in U:
    for a in A:
        try:
            r = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': a, 'Accept-Encoding': 'gzip, deflate'}), timeout=30)
            b = r.read(); print(r.status, len(b), u[-50:], '|', a[:30])
            if u.endswith('data-sets') and a == A[0]:
                b = gzip.decompress(b) if b[:2] == b'\x1f\x8b' else b
                import re; print(re.findall(r'href="([^"]+\.zip)"', b.decode('utf8', 'replace'))[:4])
        except urllib.error.HTTPError as e:
            print(e.code, u[-50:], '|', a[:30], '|', repr(e.read()[:160]))
