# US & Taiwan Stock Supply & Demand 3D City

An interactive 3D supply-chain city visualizing **65 US & Taiwan semiconductor/AI/tech companies** (38 US, 27 TW) and **104 supply-and-demand links**, with live stock quotes, USD/TWD FX conversion, 90-day daily-return Pearson correlations, quarterly balance-sheet financing debt ratios (D/E & total debt ratio), valuation targets (`targetPrice` / `cheapBuyPrice`), scenario stress-testing, and a static/edge JSON market API.

- **Live Site (GitHub Pages)**: https://black0609.github.io/us-tw-stock-city/
- **Live Market JSON**: https://black0609.github.io/us-tw-stock-city/api/market.json

> Legacy Netlify hosting configs (`netlify.toml`, `netlify/edge-functions/market-api.js`) are preserved in the repository if you ever re-enable Netlify; production hosting runs on GitHub Pages via GitHub Actions.

## Features

- **3D Interactive City**: Built with Three.js (`index.html`, `js/main.js`, `js/buildings.js`, `js/roads.js`, `js/ui.js`) — zero build step required for local preview.
- **Live Quote, Correlation & Leverage Sync**: Automated via GitHub Actions (`.github/workflows/hourly-stock-sync.yml`) during US/TW trading weekdays, prioritizing official TWSE/TPEx MIS pricing for Taiwan stocks and Yahoo Finance / Google Finance fallbacks, refreshing 90-day correlations daily, and refreshing quarterly balance-sheet leverage ratios weekly.
- **No-Churn Updates**: Skips writing `js/data.js` when no stock price or USD/TWD FX rate changed, avoiding empty commits and unnecessary deploys.
- **GitHub Pages Auto-Deploy & Market JSON (`/api/market.json`)**: Every push to `main` and every scheduled update with new data rebuilds `_site/` via `npm run build:pages` and deploys to GitHub Pages. `js/main.js` automatically reads `./api/market.json` on `*.github.io` and `/api/market` on local/Netlify hosts.
- **Netlify Edge API (`/api/market`)**: Retained handler supporting query parameters (`?market=US|TW|ALL`, `?buyOnly=true`, `?scenario=normal|ai_boom|slowdown`, `?ticker=NVDA`).

## Project Structure

```text
.
├── index.html                           # 3D Stock City entry page
├── css/style.css                        # HUD & inspector styles
├── js/
│   ├── data.js                          # 65 companies, 104 links, MARKET_META & valuation helpers
│   ├── correlations.js                  # 90D daily-return Pearson correlation data & helpers
│   ├── leverage.js                      # Quarterly balance-sheet D/E & debt ratio data & helpers
│   ├── main.js                          # Three.js scene & /api/market(.json) live sync
│   ├── buildings.js                     # 3D company buildings & valuation flags
│   ├── roads.js                         # Supply/demand traffic routes
│   └── ui.js                            # HUD, filters & company inspector
├── netlify/edge-functions/market-api.js # Market JSON handler (used by build-pages.mjs & Netlify)
├── scripts/
│   ├── build-pages.mjs                  # Static GitHub Pages bundle & api/market.json generator
│   ├── update-prices.mjs                # CLI quote updater
│   ├── update-correlations.mjs          # CLI 90D correlation updater
│   ├── update-leverage.mjs              # CLI balance-sheet leverage updater
│   └── lib/                             # Quote, correlation & leverage calculation modules
├── tests/                               # Node test suite (quotes, correlations, leverage, Pages, E2E)
├── .github/workflows/
│   ├── ci.yml                           # Push/PR syntax & test verification
│   └── hourly-stock-sync.yml            # Weekday hourly sync + GitHub Pages deploy
├── AUTOMATION.md                        # Cloud automation & GitHub Pages deployment guide
└── netlify.toml                         # Legacy Netlify publish config
```

## Development & Testing

Requires **Node.js 22+** (no third-party `npm` dependencies).

```bash
# Run the full test suite
npm test

# Preview live quote fetch without modifying js/data.js
node scripts/update-prices.mjs --dry-run

# Update js/data.js when prices or FX changed
npm run update:prices

# Refresh 90D Pearson correlations in js/correlations.js
npm run update:correlations

# Refresh quarterly financing debt ratios in js/leverage.js
npm run update:leverage

# Build the static GitHub Pages bundle into _site/
npm run build:pages
```

For cloud scheduling, CI, and GitHub Pages deployment details, see [AUTOMATION.md](./AUTOMATION.md).
