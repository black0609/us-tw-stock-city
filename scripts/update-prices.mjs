#!/usr/bin/env node
/**
 * CLI runner to refresh live US & TW stock prices and USD/TWD FX rate in js/data.js,
 * validate syntax & integrity, and optionally deploy to Netlify (us-tw-stock-city).
 *
 * Usage:
 *   node scripts/update-prices.mjs [--dry-run] [--json] [--deploy] [--require-deploy] [--help|-h]
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { updateDataFile } from './lib/quote-fetcher.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_JS_PATH = path.join(ROOT_DIR, 'js', 'data.js');
const NETLIFY_SITE_ID = 'e8e11131-123a-4c67-baf5-8417091a1fd5';

export const HELP_TEXT = `Stock Supply & Demand City — Live Quote & FX Updater

Usage:
  node scripts/update-prices.mjs [options]

Options:
  --dry-run         Fetch quotes and validate output without writing js/data.js
  --force           Write js/data.js even when stock prices and FX rate are unchanged
  --json            Emit machine-readable JSON output
  --deploy          Attempt Netlify production deploy (skips gracefully if CLI/token unavailable)
  --require-deploy  Implies --deploy; exit non-zero if deploy is skipped or fails
  -h, --help        Show this help message and exit 0`;

export function parseArgs(argv = process.argv) {
  const flags = new Set(argv.slice(2));
  const requireDeploy = flags.has('--require-deploy');
  return {
    help: flags.has('--help') || flags.has('-h'),
    dryRun: flags.has('--dry-run'),
    force: flags.has('--force'),
    json: flags.has('--json'),
    deploy: flags.has('--deploy') || requireDeploy,
    requireDeploy,
  };
}

/**
 * Build a cross-platform `npx` spawn specification that avoids Windows Node v26
 * `EINVAL` on `.cmd` shims (`shell: false`) and avoids `DEP0190` (`shell: true`).
 */
export function getNpxInvocation(args = [], { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    const comspec = env?.ComSpec || env?.COMSPEC || 'cmd.exe';
    return {
      command: comspec,
      args: ['/d', '/s', '/c', 'npx.cmd', ...args],
      options: { shell: false },
    };
  }
  return {
    command: 'npx',
    args: [...args],
    options: { shell: false },
  };
}

export function runNetlifyDeploy({
  spawnSyncImpl = spawnSync,
  env = process.env,
  platform = process.platform,
  cwd = ROOT_DIR,
} = {}) {
  const hasToken = Boolean(env?.NETLIFY_AUTH_TOKEN);
  const deployArgs = [
    '--no-install',
    'netlify',
    'deploy',
    '--prod',
    '--dir=.',
    `--site=${NETLIFY_SITE_ID}`,
  ];

  const runNpx = (npxArgs, extraEnv = {}, timeout = 30000) => {
    const inv = getNpxInvocation(npxArgs, { platform, env });
    return spawnSyncImpl(inv.command, inv.args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      env: {
        ...env,
        NPM_CONFIG_UPDATE_NOTIFIER: 'false',
        ...extraEnv,
      },
      ...inv.options,
    });
  };

  const probe = runNpx(['--no-install', 'netlify', '--version'], { NPM_CONFIG_OFFLINE: 'true' }, 10000);

  if (probe.error?.code === 'EINVAL') {
    return {
      attempted: false,
      ok: false,
      status: 'spawn_error',
      errorCode: probe.error.code,
      message: probe.error.message,
    };
  }

  if (probe.error || probe.status !== 0) {
    return {
      attempted: false,
      ok: false,
      status: 'skipped_no_cli',
      message:
        'Netlify CLI is not installed locally. Deploy via Antigravity `/automation` using Netlify MCP `deploy-site` (siteId: e8e11131-123a-4c67-baf5-8417091a1fd5), or install `netlify-cli` and set NETLIFY_AUTH_TOKEN.',
    };
  }

  if (!hasToken) {
    // Check if netlify CLI has a stored user session
    const statusRes = runNpx(['--no-install', 'netlify', 'status'], {}, 15000);
    if (statusRes.error || statusRes.status !== 0) {
      return {
        attempted: false,
        ok: false,
        status: 'skipped_no_token',
        message:
          'NETLIFY_AUTH_TOKEN is not set and Netlify CLI is not logged in. Set NETLIFY_AUTH_TOKEN or use Netlify MCP `deploy-site`.',
      };
    }
  }

  const deployRes = runNpx(deployArgs, {}, 120000);
  const ok = !deployRes.error && deployRes.status === 0;

  return {
    attempted: true,
    ok,
    status: ok ? 'deployed' : 'deploy_failed',
    exitCode: deployRes.status,
    stdout: deployRes.stdout?.trim() || '',
    stderr: (deployRes.stderr || deployRes.error?.message || '').trim(),
  };
}

export async function main(argv = process.argv) {
  const args = parseArgs(argv);

  if (args.help) {
    console.log(HELP_TEXT);
    return;
  }

  const result = await updateDataFile({
    dataJsPath: DATA_JS_PATH,
    dryRun: args.dryRun,
    forceWrite: args.force,
    logger: args.json ? { warn: () => {}, log: () => {} } : console,
  });

  let deployResult = null;
  if (args.deploy) {
    if (args.dryRun) {
      deployResult = {
        attempted: false,
        ok: !args.requireDeploy,
        status: 'skipped_dry_run',
        message: 'Deploy skipped due to --dry-run.',
      };
    } else {
      deployResult = runNetlifyDeploy();
    }
  }

  const deployFailed = Boolean(
    deployResult && ((deployResult.attempted && !deployResult.ok) || (args.requireDeploy && !deployResult.ok))
  );

  const { marketMeta } = result;
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          ok: !deployFailed,
          dryRun: args.dryRun,
          changed: result.changed,
          written: result.written,
          dataJsPath: result.dataJsPath,
          marketMeta,
          deploy: deployResult,
        },
        null,
        2
      )
    );
  } else {
    const sourceCounts = Object.values(marketMeta.tickers || {}).reduce((acc, info) => {
      const src = info?.source || 'unknown';
      acc[src] = (acc[src] || 0) + 1;
      return acc;
    }, {});
    const sourceSummary = Object.entries(sourceCounts)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');

    console.log(
      `[update-prices] ${args.dryRun ? '(DRY RUN) ' : ''}Updated ${marketMeta.summary.updated}/${marketMeta.summary.total} tickers ` +
        `(primary=${marketMeta.summary.primary}, fallback=${marketMeta.summary.fallback}, retained=${marketMeta.summary.retained}` +
        `${sourceSummary ? `; ${sourceSummary}` : ''}) | ` +
        `USD/TWD=${marketMeta.usdTwdRate} (${marketMeta.fxSource}) | ` +
        `Time=${marketMeta.updatedAtTaipei}`
    );

    if (!args.dryRun && !result.written) {
      console.log('[update-prices] No price or USD/TWD FX changes detected; skipped writing js/data.js.');
    }

    const retainedEntries = Object.entries(marketMeta.tickers).filter(
      ([, info]) => info.status === 'retained_last_known'
    );
    if (retainedEntries.length > 0) {
      console.warn(
        `[update-prices] Retained last-known prices for ${retainedEntries.length} ticker(s): ` +
          retainedEntries.map(([t]) => t).join(', ')
      );
    }

    if (deployResult) {
      console.log(`[update-prices] Deploy status: ${deployResult.status} — ${deployResult.message || ''}`);
      if (deployResult.stdout) console.log(deployResult.stdout);
      if (deployResult.stderr) console.error(deployResult.stderr);
    }
    if (args.requireDeploy && deployFailed) {
      console.error(`[update-prices] Error: --require-deploy failed with status "${deployResult.status}".`);
    }
  }

  if (deployFailed) {
    process.exitCode = 1;
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isDirectRun =
  entryPath &&
  (process.platform === 'win32'
    ? entryPath.toLowerCase() === __filename.toLowerCase()
    : entryPath === __filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error('[update-prices] Fatal error:', err);
    process.exitCode = 1;
  });
}
