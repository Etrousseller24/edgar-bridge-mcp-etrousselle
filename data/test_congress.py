# Author: E.Trousselle
import datetime as dt

from congress import company, parse, party, settle, tidy

TEXT = '''Name: Hon. X Y
SP Alphabet Inc. - Class A Common P 01/14/2025 01/14/2025 $250,001 -
Stock (GOOGL) [ST] $500,000
F\x00\x00 S\x00: New
D\x00: Purchased 50 call options.
Apple Inc. - Common Stock (AAPL) S (partial) 12/31/2024 12/31/2024 $1,001 - $15,000
[ST]
F S: New
JT US Treasury Bill [GS] P 02/03/2025 02/04/2025 $15,001 - $50,000
F S: Amended
Berkshire Hathaway Inc. (BRK.B) [ST] P 02/03/2025 02/04/2025 Over $50,000,000
F S: New'''
got = [(t['ticker'], t['class'], t['owner'], t['kind'], t['traded'], t['low'], t['note']) for t in parse(TEXT)]
assert got == [('GOOGL', 'ST', 'SP', 'P', '2025-01-14', 250001, 'Purchased 50 call options.'), ('AAPL', 'ST', 'ME', 'S*', '2024-12-31', 1001, ''), ('', 'GS', 'JT', 'P', '2025-02-03', 15001, ''), ('BRK.B', 'ST', 'ME', 'P', '2025-02-03', 50000000, '')], got

base = {'last': 'Y', 'seat': 'CA11', 'ticker': 'AAPL', 'asset': '', 'kind': 'P', 'owner': 'ME', 'low': 1001, 'traded': '2025-01-10'}
rows = [{**base, 'filed': '2025-02-01', 'doc': 'a', 'status': 'New'}, {**base, 'filed': '2025-02-01', 'doc': 'a', 'status': 'New'}, {**base, 'filed': '2025-03-01', 'doc': 'b', 'status': 'Amended'}, {**base, 'traded': '2026-01-10', 'filed': '2025-02-01', 'doc': 'a', 'status': 'New'}]
assert len(settle(rows, dt.date(2025, 6, 1))) == 2
assert tidy('Lucia Kay Ms McBath') == 'Lucia Kay McBath' and tidy('Richard Dean Dr McCormick') == 'Richard Dean McCormick' and tidy('Drew Ferguson') == 'Drew Ferguson'
assert company('Alphabet Inc. - Class A Common Stock (GOOGL) [ST]') == 'Alphabet Inc.' and company('Visa Inc. (V) [ST]') == 'Visa Inc.'
seats = {'GA06': ('mcbath', 'D'), 'GA mcbath': ('', 'D'), 'CA11': ('pelosi', 'D')}
assert [party({'last': 'McBath', 'seat': 'GA07'}, seats), party({'last': 'Pelosi', 'seat': 'CA11'}, seats), party({'last': 'Nobody', 'seat': 'CA11'}, seats)] == ['D', 'D', '']
print('data: all good')
