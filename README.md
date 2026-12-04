# US & Taiwan Stock Supply & Demand 3D City

An interactive 3D supply-chain city visualizing **64 US & Taiwan semiconductor/AI/tech companies** (38 US, 26 TW) and **100 supply-and-demand links**, with live stock quotes, USD/TWD FX conversion, valuation targets (`targetPrice` / `cheapBuyPrice`), scenario stress-testing, and a JSON Edge API.

- **Live Site**: https://us-tw-stock-city.netlify.app
- **Live Market API**: https://us-tw-stock-city.netlify.app/api/market

## Features

- **3D Interactive City**: Built with Three.js (`index.html`, `js/main.js`, `js/buildings.js`, `js/roads.js`, `js/ui.js`) — zero build step required.
- **Live Quote & FX Sync**: Automated via GitHub Actions (`.github/workflows/hourly-stock-sync.yml`) during US/TW trading weekdays, prioritizing official TWSE/TPEx MIS pricing for Taiwan stocks and Yahoo Finance / Google Finance fallbacks.
- **No-Churn Updates**: Skips writing `js/data.js` when no stock price or USD/TWD FX rate changed, avoiding empty commits and unnecessary Netlify builds.
- **Netlify Edge API (`/api/market`)**: Serves filtered market data with 1-hour CDN caching and query parameters:
  - `?market=US|TW|ALL`
  - `?buyOnly=true`
  - `?scenario=normal|ai_boom|slowdown`
  - `?ticker=NVDA` or `?ticker=2330.TW`

## Project Structure

```text
.
├── index.html                           # 3D Stock City entry page
├── css/style.css                        # HUD & inspector styles
├── js/
│   ├── data.js                          # 64 companies, 100 links, MARKET_META & valuation helpers
│   ├── main.js                          # Three.js scene & /api/market live sync
│   ├── buildings.js                     # 3D company buildings & valuation flags
│   ├── roads.js                         # Supply/demand traffic routes
│   └── ui.js                            # HUD, filters & company inspector
├── netlify/edge-functions/market-api.js # Netlify Edge Function for GET /api/market
├── scripts/
│   ├── update-prices.mjs                # CLI quote updater
│   └── lib/quote-fetcher.mjs            # Multi-source quote & FX fetcher + atomic validator
├── tests/market-sync.test.mjs           # Node test suite (quotes, API, valuation, E2E)
├── .github/workflows/
│   ├── ci.yml                           # Push/PR syntax & test verification
│   └── hourly-stock-sync.yml            # Weekday hourly live price sync
├── AUTOMATION.md                        # Cloud automation & Netlify linking guide
└── netlify.toml                         # Netlify publish config
```

## Development & Testing

Requires **Node.js 20+** (no third-party `npm` dependencies).

```bash
# Run the full test suite
npm test

# Preview live quote fetch without modifying js/data.js
node scripts/update-prices.mjs --dry-run

# Update js/data.js when prices or FX changed
npm run update:prices
```

For cloud scheduling, CI, and Netlify auto-deploy configuration, see [AUTOMATION.md](./AUTOMATION.md).
