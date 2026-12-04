# Hourly Stock Sync Automation (`0 * * * *` `Asia/Taipei`)

This project supports hourly stock quote + USD/TWD FX updates on the hour (`0 * * * *`, `Asia/Taipei` / UTC+8) across both the local `js/data.js` dataset and the live Netlify site `us-tw-stock-city` (`e8e11131-123a-4c67-baf5-8417091a1fd5`).

## `/automation` Configuration

Machine-readable specification: [`automation/hourly-stock-sync.json`](./automation/hourly-stock-sync.json)

- **Cron Schedule**: `0 * * * *`
- **Timezone**: `Asia/Taipei` (UTC+8)
- **Working Directory**: `c:\Users\Fox\Stock model`
- **Target Netlify Site**: `us-tw-stock-city` (`e8e11131-123a-4c67-baf5-8417091a1fd5`)

### Recommended `/automation` Prompt

> Run every hour on the hour (`0 * * * *`, timezone `Asia/Taipei`) in `c:\Users\Fox\Stock model`:
> 1. Execute `node scripts/update-prices.mjs` to fetch live USD/TWD FX and all 40 US/TW stock prices (Yahoo Finance v8 primary -> Google Finance `ds:2` fallback -> TWSE/TPEx MIS & open.er-api fallback -> last-known retention) and atomically update `js/data.js`.
> 2. Validate `node --check js/data.js`.
> 3. Deploy `c:\Users\Fox\Stock model` to Netlify site `e8e11131-123a-4c67-baf5-8417091a1fd5` (`us-tw-stock-city`) via Netlify MCP `netlify-deploy-services-updater` (`deploy-site`) or `node scripts/update-prices.mjs --deploy` (when `netlify-cli` + `NETLIFY_AUTH_TOKEN` are configured).
> 4. Verify `https://us-tw-stock-city.netlify.app/api/market` returns HTTP 200 JSON with the updated `updatedAt` and stock prices.

## Deployment Modes

1. **Agent `/automation` + Netlify MCP (Zero local CLI auth required)**:
   - Run `node scripts/update-prices.mjs`
   - Call MCP tool `netlify-deploy-services-updater` with `operation: "deploy-site"` and `siteId: "e8e11131-123a-4c67-baf5-8417091a1fd5"`.
   - Every production deploy atomically refreshes both `js/data.js` and the bundled Edge Function `/api/market`, and automatically invalidates Netlify's CDN cache.

2. **CLI / Windows Task Scheduler (`NETLIFY_AUTH_TOKEN`)**:
   - Install `netlify-cli` (`npm.cmd install -D netlify-cli` or global) and set `NETLIFY_AUTH_TOKEN`.
   - Note: On Windows PowerShell, ExecutionPolicy blocks bare `npm`/`npx`; always use `npm.cmd`, `npx.cmd`, `node`, or `powershell -ExecutionPolicy Bypass`.
   - Register the hourly Windows Scheduled Task (`0 * * * *` in `Taipei Standard Time`):
     ```powershell
     powershell -ExecutionPolicy Bypass -File ".\scripts\register-hourly-task.ps1"
     ```
   - Or run a single hourly sync manually:
     ```powershell
     powershell -ExecutionPolicy Bypass -File ".\scripts\hourly-sync.ps1"
     ```

## Verification Steps

```powershell
node scripts/update-prices.mjs --dry-run --json
node scripts/update-prices.mjs
node --check js/data.js
node --test tests/market-sync.test.mjs
curl.exe -i "https://us-tw-stock-city.netlify.app/api/market"
```
