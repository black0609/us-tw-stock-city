#!/usr/bin/env node
/**
 * CLI runner to fetch 6-month daily historical closes from Yahoo Finance,
 * compute 90-trading-day Pearson correlations across all 65 US/TW companies
 * and 104 supply/demand links, and atomically update js/correlations.js.
 *
 * Usage:
 *   node scripts/update-correlations.mjs [--dry-run] [--json] [--window 90] [--help|-h]
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WINDOW_DAYS,
  updateCorrelationsFile,
} from './lib/correlation.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_JS_PATH = path.join(ROOT_DIR, 'js', 'data.js');
const CORRELATIONS_JS_PATH = path.join(ROOT_DIR, 'js', 'correlations.js');

export const HELP_TEXT = `Stock Supply & Demand City — Historical Return Correlation Updater

Usage:
  node scripts/update-correlations.mjs [options]

Options:
  --dry-run        Fetch historical data and compute correlations without writing js/correlations.js
  --window <days>  Rolling trading-day window for Pearson correlation (default: ${DEFAULT_WINDOW_DAYS})
  --json           Emit machine-readable JSON output
  -h, --help       Show this help message and exit 0`;

export function parseArgs(argv = process.argv) {
  const args = argv.slice(2);
  let windowDays = DEFAULT_WINDOW_DAYS;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--window' && args[i + 1]) {
      const parsed = Number.parseInt(args[i + 1], 10);
      if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 250) {
        windowDays = parsed;
      }
    }
  }

  const flags = new Set(args);
  return {
    help: flags.has('--help') || flags.has('-h'),
    dryRun: flags.has('--dry-run'),
    json: flags.has('--json'),
    windowDays,
  };
}

export async function main(argv = process.argv) {
  const args = parseArgs(argv);

  if (args.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  const result = await updateCorrelationsFile({
    dataJsPath: DATA_JS_PATH,
    correlationsJsPath: CORRELATIONS_JS_PATH,
    windowDays: args.windowDays,
    dryRun: args.dryRun,
  });

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: result.dryRun,
          written: result.written,
          meta: result.meta,
          failedTickers: result.failedTickers,
        },
        null,
        2
      )
    );
    return 0;
  }

  const s = result.meta.summary;
  console.log(
    `[update-correlations] ${result.dryRun ? 'DRY RUN' : 'UPDATED'} (${result.meta.updatedAtTaipei})`
  );
  console.log(
    `  Window: ${result.meta.windowDays} trading days | Companies: ${s.computedCompanies}/${s.totalCompanies} | Links: ${s.computedLinks}/${s.totalLinks}`
  );
  console.log(
    `  Avg Link r: ${s.avgLinkCorrelation ?? 'N/A'} | Strong Positive (>=0.7): ${s.strongPositiveLinks} | Divergent (<0.15): ${s.divergentLinks}`
  );
  if (result.failedTickers.length > 0) {
    console.warn(
      `  Failed tickers (${result.failedTickers.length}): ${result.failedTickers.map((f) => f.ticker).join(', ')}`
    );
  }
  return 0;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error('[update-correlations] Fatal error:', err?.stack || err?.message || err);
      process.exit(1);
    }
  );
}
