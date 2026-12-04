# Cloud Automation & CI (`GitHub Actions` + `Netlify`)

This project runs fully in the cloud using **GitHub Actions** for scheduled quote synchronization and continuous integration, paired with **Netlify Git-based Auto-Deploy** for hosting both the 3D frontend and the `/api/market` Edge Function.

## Architecture Overview

```text
GitHub Actions (hourly-stock-sync.yml)
  └─ Mon-Fri UTC hourly (+ Sat 00:00-02:00 UTC for US Fri close/after-hours)
  └─ Runs: node scripts/update-prices.mjs
  └─ Fetches live USD/TWD FX + 65 US/TW stock quotes
       (TWSE/TPEx MIS -> Yahoo Finance v8 -> Google Finance ds:2 -> last-known fallback)
  └─ Skips writing js/data.js if all prices & FX are unchanged
  └─ Validates syntax (node --check js/data.js) & runs npm test
  └─ Commits & pushes js/data.js to main (with concurrency guard + git pull --rebase)
        │
        ▼
Netlify Auto-Deploy (linked to GitHub `main`)
  └─ Automatically publishes static assets + Edge Function (`/api/market`)
  └─ Automatically invalidates Netlify CDN cache
```

## Workflows

### 1. Hourly Stock Price Sync (`.github/workflows/hourly-stock-sync.yml`)

- **Schedule**:
  - `0 * * * 1-5` (hourly Monday–Friday UTC)
  - `0 0-2 * * 6` (Saturday 00:00–02:00 UTC, covering US Friday close & after-hours / Taipei Saturday 08:00–10:00)
- **Manual Trigger**: `workflow_dispatch` in the GitHub Actions tab, with an optional `force` boolean input (`--force`) to rewrite `js/data.js` even when quotes and FX are unchanged.
- **No-Change Skip**: `updateDataFile` compares freshly fetched prices and `usdTwdRate` against the baseline `js/data.js`. If nothing changed, `js/data.js` is left untouched so no empty commit or unnecessary Netlify build is triggered.
- **Safety**: Uses `concurrency: { group: hourly-stock-sync, cancel-in-progress: false }`, runs `npm test` before committing, and rebases onto `origin/main` before pushing.

### 2. Continuous Integration (`.github/workflows/ci.yml`)

- **Triggers**: Every `push` and `pull_request` targeting `main`.
- **Checks**:
  - `node --check` on all JavaScript/ESM modules (`js/*.js`, `scripts/*.mjs`, `scripts/lib/*.mjs`, `netlify/edge-functions/*.js`)
  - Full `npm test` suite (`node --test tests/*.test.mjs`)

## Connecting Netlify to GitHub (One-Time Setup)

To enable zero-secret automatic deploys whenever `main` is updated:

1. Open the Netlify Dashboard for site **`us-tw-stock-city`** (`https://us-tw-stock-city.netlify.app`).
2. Go to **Site configuration → Build & deploy → Continuous deployment → Repository**.
3. Click **Link repository** (or **Manage repository → Link to a different repository**) and select **`black0609/us-tw-stock-city`**.
4. Confirm build settings (also defined in `netlify.toml`):
   - **Branch to deploy**: `main`
   - **Build command**: *(leave empty)*
   - **Publish directory**: `.`
5. Save. Every push to `main` (manual PR merge or hourly GitHub Actions sync) will automatically deploy the site and `/api/market` Edge Function.

## Local & Manual Commands

```bash
# Dry-run quote fetch without modifying js/data.js
node scripts/update-prices.mjs --dry-run --json

# Update js/data.js only when prices or USD/TWD FX changed
npm run update:prices

# Force update js/data.js timestamp even if unchanged
node scripts/update-prices.mjs --force

# Run test suite
npm test

# Verify live Netlify Edge Function endpoint
curl -i "https://us-tw-stock-city.netlify.app/api/market"
```
