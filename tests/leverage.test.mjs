import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { COMPANIES } from '../js/data.js';
import {
  LEVERAGE_META,
  COMPANY_LEVERAGE,
  classifyLeverage,
  getCompanyLeverage,
} from '../js/leverage.js';
import {
  parseYahooBalanceSheetMetrics,
  updateLeverageFile,
} from '../scripts/lib/leverage.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('js/leverage.js exports valid financing debt ratios for all 65 companies', () => {
  assert.equal(LEVERAGE_META.source, 'yahoo_fundamentals_timeseries');
  assert.equal(LEVERAGE_META.summary.totalCompanies, COMPANIES.length);
  assert.equal(LEVERAGE_META.summary.computedCompanies, COMPANIES.length);

  for (const comp of COMPANIES) {
    const lev = getCompanyLeverage(comp.id);
    assert.ok(lev, `Missing leverage data for ${comp.ticker}`);
    assert.ok(lev.risk && lev.risk.label && lev.risk.cls);
    if (!lev.negativeEquity) {
      assert.ok(
        lev.debtToEquityPct == null || (Number.isFinite(lev.debtToEquityPct) && lev.debtToEquityPct >= 0),
        `Invalid D/E for ${comp.ticker}: ${lev.debtToEquityPct}`
      );
    }
    assert.ok(
      lev.debtRatioPct == null || (Number.isFinite(lev.debtRatioPct) && lev.debtRatioPct >= 0),
      `Invalid Debt Ratio for ${comp.ticker}: ${lev.debtRatioPct}`
    );
  }
});

test('parseYahooBalanceSheetMetrics computes D/E, debt ratio, financing debt ratio, and negative equity', () => {
  const payload = {
    timeseries: {
      result: [
        {
          meta: { type: ['quarterlyTotalDebt'] },
          quarterlyTotalDebt: [
            { asOfDate: '2026-06-30', reportedValue: { raw: 400 } },
            { asOfDate: '2026-09-30', reportedValue: { raw: 500 } },
          ],
        },
        {
          meta: { type: ['quarterlyStockholdersEquity'] },
          quarterlyStockholdersEquity: [
            { asOfDate: '2026-09-30', reportedValue: { raw: 1000 } },
          ],
        },
        {
          meta: { type: ['quarterlyTotalAssets'] },
          quarterlyTotalAssets: [
            { asOfDate: '2026-09-30', reportedValue: { raw: 2000 } },
          ],
        },
        {
          meta: { type: ['quarterlyTotalLiabilitiesNetMinorityInterest'] },
          quarterlyTotalLiabilitiesNetMinorityInterest: [
            { asOfDate: '2026-09-30', reportedValue: { raw: 900 } },
          ],
        },
      ],
    },
  };

  const metrics = parseYahooBalanceSheetMetrics(payload);
  assert.equal(metrics.asOfDate, '2026-09-30');
  assert.equal(metrics.periodType, 'quarterly');
  assert.equal(metrics.debtToEquityPct, 50);
  assert.equal(metrics.debtRatioPct, 45);
  assert.equal(metrics.financingDebtRatioPct, 25);
  assert.equal(metrics.negativeEquity, false);

  const negPayload = {
    timeseries: {
      result: [
        {
          meta: { type: ['quarterlyTotalDebt'] },
          quarterlyTotalDebt: [{ asOfDate: '2026-09-30', reportedValue: { raw: 1200 } }],
        },
        {
          meta: { type: ['quarterlyStockholdersEquity'] },
          quarterlyStockholdersEquity: [{ asOfDate: '2026-09-30', reportedValue: { raw: -200 } }],
        },
        {
          meta: { type: ['quarterlyTotalAssets'] },
          quarterlyTotalAssets: [{ asOfDate: '2026-09-30', reportedValue: { raw: 1500 } }],
        },
      ],
    },
  };
  const negMetrics = parseYahooBalanceSheetMetrics(negPayload);
  assert.equal(negMetrics.negativeEquity, true);
  assert.equal(negMetrics.debtToEquityPct, null);
  assert.equal(classifyLeverage(negMetrics).key, 'high');
});

test('classifyLeverage categorizes low, healthy, moderate, high, and unavailable bands', () => {
  assert.equal(classifyLeverage({ debtToEquityPct: 12, debtRatioPct: 24 }).key, 'low');
  assert.equal(classifyLeverage({ debtToEquityPct: 45, debtRatioPct: 42 }).key, 'healthy');
  assert.equal(classifyLeverage({ debtToEquityPct: 95, debtRatioPct: 60 }).key, 'moderate');
  assert.equal(classifyLeverage({ debtToEquityPct: 180, debtRatioPct: 68 }).key, 'high');
  assert.equal(classifyLeverage({ debtToEquityPct: 50, debtRatioPct: 80 }).key, 'high');
  assert.equal(classifyLeverage({ negativeEquity: true }).key, 'high');
  assert.equal(classifyLeverage(null).key, 'unavailable');
});

test('updateLeverageFile generates and validates a standalone js/leverage.js with mocked fetch', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stock-city-lev-'));
  const outPath = path.join(tmpDir, 'leverage.js');

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        timeseries: {
          result: [
            {
              meta: { type: ['quarterlyTotalDebt'] },
              quarterlyTotalDebt: [{ asOfDate: '2026-09-30', reportedValue: { raw: 300 } }],
            },
            {
              meta: { type: ['quarterlyStockholdersEquity'] },
              quarterlyStockholdersEquity: [{ asOfDate: '2026-09-30', reportedValue: { raw: 1000 } }],
            },
            {
              meta: { type: ['quarterlyTotalAssets'] },
              quarterlyTotalAssets: [{ asOfDate: '2026-09-30', reportedValue: { raw: 1600 } }],
            },
            {
              meta: { type: ['quarterlyTotalLiabilitiesNetMinorityInterest'] },
              quarterlyTotalLiabilitiesNetMinorityInterest: [
                { asOfDate: '2026-09-30', reportedValue: { raw: 600 } },
              ],
            },
          ],
        },
      };
    },
  });

  try {
    const res = await updateLeverageFile({
      dataJsPath: path.join(ROOT_DIR, 'js', 'data.js'),
      leverageJsPath: outPath,
      fetchImpl: mockFetch,
      sleepFn: async () => {},
      concurrency: 10,
    });

    assert.equal(res.written, true);
    assert.equal(res.failedTickers.length, 0);
    assert.equal(res.meta.summary.computedCompanies, COMPANIES.length);

    const written = await fs.readFile(outPath, 'utf8');
    assert.ok(written.includes('export const LEVERAGE_META ='));
    assert.ok(written.includes('export const COMPANY_LEVERAGE ='));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('update-leverage.mjs CLI supports --help', async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    path.join(ROOT_DIR, 'scripts', 'update-leverage.mjs'),
    '--help',
  ]);
  assert.ok(stdout.includes('Financing Debt Ratio Updater'));
  assert.ok(stdout.includes('--dry-run'));
});
