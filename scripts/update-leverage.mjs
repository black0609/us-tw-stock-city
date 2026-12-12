#!/usr/bin/env node
/**
 * CLI runner to fetch latest quarterly/annual balance-sheet leverage ratios
 * (Debt-to-Equity & Debt-to-Assets) for all 65 US/TW companies from Yahoo Finance
 * and atomically update js/leverage.js.
 *
 * Usage:
 *   node scripts/update-leverage.mjs [--dry-run] [--json] [--help|-h]
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateLeverageFile } from './lib/leverage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_JS_PATH = path.join(ROOT_DIR, 'js', 'data.js');
const LEVERAGE_JS_PATH = path.join(ROOT_DIR, 'js', 'leverage.js');

export const HELP_TEXT = `Stock Supply & Demand City — Balance-Sheet Financing Debt Ratio Updater

Usage:
  node scripts/update-leverage.mjs [options]

Options:
  --dry-run    Fetch balance-sheet data without writing js/leverage.js
  --json       Emit machine-readable JSON output
  -h, --help   Show this help message and exit 0`;

export function parseArgs(argv = process.argv) {
  const flags = new Set(argv.slice(2));
  return {
    help: flags.has('--help') || flags.has('-h'),
    dryRun: flags.has('--dry-run'),
    json: flags.has('--json'),
  };
}

export async function main(argv = process.argv) {
  const args = parseArgs(argv);

  if (args.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  const result = await updateLeverageFile({
    dataJsPath: DATA_JS_PATH,
    leverageJsPath: LEVERAGE_JS_PATH,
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
    `[update-leverage] ${result.dryRun ? 'DRY RUN' : 'UPDATED'} (${result.meta.updatedAtTaipei})`
  );
  console.log(
    `  Companies: ${s.computedCompanies}/${s.totalCompanies} | Avg D/E: ${s.avgDebtToEquityPct ?? 'N/A'}% | Avg Debt Ratio: ${s.avgDebtRatioPct ?? 'N/A'}%`
  );
  console.log(
    `  High Leverage Risk: ${s.highRiskCount} | Low Debt Healthy: ${s.lowRiskCount}`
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
      console.error('[update-leverage] Fatal error:', err?.stack || err?.message || err);
      process.exit(1);
    }
  );
}
