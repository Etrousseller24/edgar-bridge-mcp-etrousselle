# EDGAR Bridge

**Ask Claude about any company that reports to the U.S. SEC, with answers from the original filings.**

A small, read-only [MCP](https://modelcontextprotocol.io) server that runs free on your own Cloudflare account. No server to maintain, no API keys to buy, no dependencies.

[Español](README.es.md) · [Privacy](PRIVACY.md) · [MIT License](LICENSE)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Etrousseller24/edgar-bridge-mcp-etrousselle)

## What you can ask

- "Did IonQ say its disclosure controls were not effective? Quote the paragraph."
- "How has Visa's operating cash flow changed since 2020?"
- "Have Nvidia's executives sold shares this quarter? Were the sales planned?"
- "Which 8-K reports has Boeing filed this year, and what were they about?"

## Tools

| Tool | What it returns |
|---|---|
| `find_company` | Company name and SEC number (CIK) from a ticker |
| `get_financial_facts` | Reported figures (XBRL), with the date each one first became public |
| `list_filings` | 10-K, 10-Q, 8-K and other filings, with links and 8-K event codes |
| `get_insider_trades` | Purchases and sales by officers and directors (Form 4), and whether a 10b5-1 plan was used |
| `search_filing_text` | Filings that contain an exact phrase |
| `read_filing_excerpt` | The text around that phrase, or the beginning of the document, ready to quote |
| `get_short_interest` | Shares sold short and days to cover, from FINRA, twice a month |

All of them only read. None can change anything.

**Optional extra.** Add a free [Finnhub](https://finnhub.io/register) key as a secret named `FINNHUB_KEY` and three more tools appear: `get_earnings` (results against estimates and the next report date), `get_company_news` and `get_analyst_ratings`. They stay off on public servers, because Finnhub's free plan is for personal use.

## Set it up

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account and a GitHub account.

1. Press **Deploy to Cloudflare** above.
2. Fill in two values:
   - `CONTACT_EMAIL`: your email. The SEC [asks automated tools to say who they are](https://www.sec.gov/os/accessing-edgar-data).
   - `ACCESS_KEY`: a private key you invent, with 16 to 80 letters, numbers, `-` or `_`.
3. When it finishes, open `https://<your-worker>.workers.dev/<ACCESS_KEY>`. The page checks the connection with the SEC and shows the address to copy.
4. In Claude, go to **Customize → Connectors → Add custom connector** and paste that address.

It uses standard Streamable HTTP, so other MCP clients should work with the same address.

**Without GitHub:** create a Worker in the Cloudflare dashboard, choose **Edit code**, paste [`src/index.js`](src/index.js), deploy, and add both values under **Settings → Variables and Secrets**.

## Good to know

- **Fits the free plan.** Each call is built to stay within Cloudflare's 10 ms of computing time. That is why it caps at 8 concepts or 10 insider forms per call.
- **Respects the SEC.** It sends about 7 requests per second at most. The SEC allows 10.
- **Cash flow figures are year to date.** To get one quarter, subtract the previous period.
- **What EDGAR does not have:** share prices, analyst estimates and call transcripts.
- **Foreign companies** often report under `ifrs-full` instead of `us-gaap`. Use `ifrs-full:Revenue`.
- This is information, not investment advice.

## Running a public server

Set `PUBLIC_MODE` to `yes` in `wrangler.jsonc` to open `/mcp` to everyone. Before you do:

- You become the operator. Every request reaches the SEC under your email.
- Everyone shares the same SEC limit and the same Cloudflare daily allowance.
- Publish your own privacy page. [PRIVACY.md](PRIVACY.md) is a starting point.

## Development

```sh
npm install
npm test        # runs in Cloudflare's own runtime, against a fake SEC
cp .dev.vars.example .dev.vars && npm run dev
```

Pull requests are welcome. Keep it small, read-only and free of dependencies.

## Disclaimer

Independent project, not affiliated with or endorsed by the U.S. Securities and Exchange Commission. EDGAR and SEC are trademarks of the U.S. Securities and Exchange Commission. Always check important figures in the original filing.

Created by **Emiliano Trousselle** **(E.Trousselle)**.
