# Cloud Automation & CI (`GitHub Actions` + `GitHub Pages`)

This project runs fully in the cloud using **GitHub Actions** for scheduled market data synchronization and continuous integration, paired with **GitHub Pages** for free, unlimited static hosting of the 3D frontend and `/api/market.json`.

## Architecture Overview

```text
GitHub Actions (hourly-stock-sync.yml)
  └─ Triggers:
       • schedule: Mon-Fri UTC hourly (+ Sat 00:00-02:00 UTC for US Fri close/after-hours)
       • push to main (ignoring README.md / AUTOMATION.md)
       • workflow_dispatch (optional `force` boolean input)
  └─ sync-and-build job:
       • Runs: node scripts/update-prices.mjs (TWSE/TPEx MIS -> Yahoo v8 -> Google ds:2 -> retained)
       • Refreshes js/correlations.js daily (>= 18h stale or forced)
       • Refreshes js/leverage.js weekly (>= 168h stale or forced)
       • Validates syntax (node --check) & runs npm test
       • Commits & pushes changed data files to main with [skip ci]
       • Runs npm run build:pages -> generates _site/ + _site/api/market.json
       • Uploads _site/ artifact via actions/upload-pages-artifact@v5
        │
        ▼
  └─ deploy job (actions/deploy-pages@v5)
       • Publishes https://black0609.github.io/us-tw-stock-city/
       • Publishes https://black0609.github.io/us-tw-stock-city/api/market.json
```

> **Why sync, build, and deploy live in one workflow:** Commits pushed with `GITHUB_TOKEN` do not trigger separate `on: push` workflows. Keeping data sync, `npm run build:pages`, and `actions/deploy-pages@v5` in `hourly-stock-sync.yml` guarantees every hourly market update publishes to GitHub Pages immediately.

## Workflows

### 1. Hourly Stock Price Sync & Pages Deploy (`.github/workflows/hourly-stock-sync.yml`)

- **Schedule**:
  - `0 * * * 1-5` (hourly Monday–Friday UTC)
  - `0 0-2 * * 6` (Saturday 00:00–02:00 UTC, covering US Friday close & after-hours / Taipei Saturday 08:00–10:00)
- **Push to `main`**: Skips data fetching and rebuilds/deploys GitHub Pages immediately after verifying JS syntax.
- **Manual Trigger**: `workflow_dispatch` in the GitHub Actions tab, with an optional `force` boolean input (`--force`) to rewrite `js/data.js`, `js/correlations.js`, and `js/leverage.js` even if unchanged/fresh.
- **No-Change Skip**: `updateDataFile` compares freshly fetched prices and `usdTwdRate` against the baseline `js/data.js`. On scheduled runs with no changes, no commit or Pages deploy is performed.
- **Safety**: Uses `concurrency: { group: hourly-stock-sync-pages, cancel-in-progress: false }`, runs `npm test` before committing, and rebases onto `origin/main` before pushing.

### 2. Continuous Integration (`.github/workflows/ci.yml`)

- **Triggers**: Every `push` and `pull_request` targeting `main`.
- **Checks**:
  - `node --check` on all JavaScript/ESM modules (`js/*.js`, `scripts/*.mjs`, `scripts/lib/*.mjs`, `netlify/edge-functions/*.js`)
  - Full `npm test` suite (`node --test tests/*.test.mjs`)

## Legacy Netlify Hosting (Optional)

The repository retains `netlify.toml` and `netlify/edge-functions/market-api.js`. Production hosting was migrated to GitHub Pages because Netlify free-tier build credits were exhausted by frequent auto-deploys. `scripts/build-pages.mjs` directly reuses `netlify/edge-functions/market-api.js` to emit `_site/api/market.json`.

To stop `netlify[bot]` from posting failed Deploy Preview comments on future PRs, open the Netlify Dashboard for `us-tw-stock-city` → **Site configuration → Build & deploy → Continuous deployment** and unlink the GitHub repository.

## Local & Manual Commands

```bash
# Dry-run quote fetch without modifying js/data.js
node scripts/update-prices.mjs --dry-run --json

# Update js/data.js only when prices or USD/TWD FX changed
npm run update:prices

# Force update js/data.js timestamp even if unchanged
node scripts/update-prices.mjs --force

# Refresh 90D daily-return Pearson correlations
npm run update:correlations

# Refresh quarterly balance-sheet financing debt ratios (D/E & total debt ratio)
npm run update:leverage

# Build the static GitHub Pages bundle into _site/
npm run build:pages

# Run test suite
npm test

# Verify live GitHub Pages site & JSON endpoint
curl -i "https://black0609.github.io/us-tw-stock-city/api/market.json"
```
