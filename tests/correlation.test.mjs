import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { COMPANIES, LINKS } from '../js/data.js';
import {
  CORRELATION_META,
  LINK_CORRELATIONS,
  COMPANY_CORRELATIONS,
  classifyCorrelation,
  getLinkCorrelation,
  getCompanyCorrelation,
} from '../js/correlations.js';
import {
  parseYahooHistoricalCloses,
  computeDailyReturns,
  buildCrossMarketAlignedPairs,
  computePearsonCorrelation,
  buildCorrelationDataset,
  updateCorrelationsFile,
} from '../scripts/lib/correlation.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeReturnSeries(dates, values) {
  const map = new Map();
  for (let i = 0; i < dates.length; i += 1) {
    map.set(dates[i], values[i]);
  }
  return map;
}

test('js/correlations.js exports valid 90D Pearson correlation data for all 65 companies and 104 links', () => {
  assert.equal(CORRELATION_META.windowDays, 90);
  assert.equal(CORRELATION_META.method, 'pearson_daily_return');
  assert.equal(CORRELATION_META.crossMarketAlignment, 'us_close_to_next_tw_open');
  assert.equal(CORRELATION_META.summary.totalCompanies, COMPANIES.length);
  assert.equal(CORRELATION_META.summary.totalLinks, LINKS.length);

  for (const link of LINKS) {
    const entry = getLinkCorrelation(link.id);
    assert.ok(entry, `Missing correlation entry for link ${link.id}`);
    assert.ok(
      Number.isFinite(entry.r) && entry.r >= -1 && entry.r <= 1,
      `Invalid r=${entry.r} for link ${link.id}`
    );
    assert.ok(entry.n >= 20, `Expected n>=20 for link ${link.id}, got ${entry.n}`);
    assert.ok(entry.label && entry.linkInsight);
  }

  for (const comp of COMPANIES) {
    const profile = getCompanyCorrelation(comp.id);
    assert.ok(profile, `Missing correlation profile for company ${comp.id}`);
    assert.ok(Array.isArray(profile.topPositive) && profile.topPositive.length > 0);
    assert.ok(Array.isArray(profile.topDivergent) && profile.topDivergent.length > 0);
    for (const peer of [...profile.topPositive, ...profile.topDivergent]) {
      assert.notEqual(peer.id, comp.id);
      assert.ok(peer.r >= -1 && peer.r <= 1);
      assert.equal(typeof peer.isLinked, 'boolean');
    }
  }
});

test('parseYahooHistoricalCloses prefers adjclose, handles timezone dates, and skips nulls', () => {
  const payload = {
    chart: {
      result: [
        {
          meta: { exchangeTimezoneName: 'America/New_York' },
          timestamp: [
            Date.UTC(2026, 9, 1, 13, 30) / 1000,
            Date.UTC(2026, 9, 2, 13, 30) / 1000,
            Date.UTC(2026, 9, 5, 13, 30) / 1000,
            Date.UTC(2026, 9, 6, 13, 30) / 1000,
          ],
          indicators: {
            quote: [{ close: [100, null, 110, 121] }],
            adjclose: [{ adjclose: [99, null, 108.9, 119.79] }],
          },
        },
      ],
    },
  };

  const closes = parseYahooHistoricalCloses(payload);
  assert.equal(closes.size, 3);
  assert.equal(closes.get('2026-10-01'), 99);
  assert.equal(closes.get('2026-10-05'), 108.9);
  assert.equal(closes.get('2026-10-06'), 119.79);

  const returns = computeDailyReturns(closes);
  assert.equal(returns.size, 2);
  assert.ok(Math.abs(returns.get('2026-10-05') - 0.1) < 1e-6);
  assert.ok(Math.abs(returns.get('2026-10-06') - 0.1) < 1e-6);
});

test('computePearsonCorrelation computes exact +1/-1, respects windowDays/minOverlap, and aligns US->next TW day', () => {
  const dates = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 7, 1 + i));
    return d.toISOString().slice(0, 10);
  });
  const baseVals = dates.map((_, i) => ((i % 7) - 3) * 0.01);
  const posVals = baseVals.map((v) => v * 1.5 + 0.002);
  const negVals = baseVals.map((v) => -v * 0.8 - 0.001);

  const retA = makeReturnSeries(dates, baseVals);
  const retPos = makeReturnSeries(dates, posVals);
  const retNeg = makeReturnSeries(dates, negVals);

  const rPos = computePearsonCorrelation(retA, retPos, { windowDays: 25, minOverlap: 20 });
  assert.deepEqual(rPos, { r: 1, n: 25 });

  const rNeg = computePearsonCorrelation(retA, retNeg, { windowDays: 25, minOverlap: 20 });
  assert.deepEqual(rNeg, { r: -1, n: 25 });

  const tooShort = computePearsonCorrelation(retA, retPos, { windowDays: 25, minOverlap: 40 });
  assert.equal(tooShort, null);

  // Cross-market alignment: US day t aligns with TW day t+1
  const usDates = [];
  const twDates = [];
  const usVals = [];
  const twVals = [];
  for (let i = 0; i < 25; i += 1) {
    const dUs = new Date(Date.UTC(2026, 8, 1 + i));
    const dTw = new Date(Date.UTC(2026, 8, 2 + i));
    usDates.push(dUs.toISOString().slice(0, 10));
    twDates.push(dTw.toISOString().slice(0, 10));
    const v = Math.sin(i + 1) * 0.02;
    usVals.push(v);
    twVals.push(v * 0.9);
  }
  const usRet = makeReturnSeries(usDates, usVals);
  const twRet = makeReturnSeries(twDates, twVals);

  const alignedPairs = buildCrossMarketAlignedPairs(usRet, twRet);
  assert.equal(alignedPairs.length, 25);

  const rCross = computePearsonCorrelation(usRet, twRet, {
    windowDays: 90,
    minOverlap: 20,
    marketA: 'US',
    marketB: 'TW',
  });
  assert.deepEqual(rCross, { r: 1, n: 25 });
});

test('classifyCorrelation classifies all correlation bands accurately', () => {
  assert.equal(classifyCorrelation(0.82).key, 'strong_positive');
  assert.equal(classifyCorrelation(0.55).key, 'moderate_positive');
  assert.equal(classifyCorrelation(0.25).key, 'weak_positive');
  assert.equal(classifyCorrelation(0.05).key, 'neutral');
  assert.equal(classifyCorrelation(-0.25).key, 'weak_negative');
  assert.equal(classifyCorrelation(-0.6).key, 'negative');
  assert.equal(classifyCorrelation(null).key, 'unavailable');
});

test('updateCorrelationsFile generates and validates a standalone correlations module with mocked fetch', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stock-city-corr-'));
  const outPath = path.join(tmpDir, 'correlations.js');

  const timestamps = Array.from({ length: 40 }, (_, i) => Date.UTC(2026, 8, 1 + i, 14, 0) / 1000);
  const mockFetch = async (url) => {
    const isTw = url.includes('.TW');
    const closes = timestamps.map((_, i) =>
      isTw ? 100 + Math.sin(i * 0.5) * 8 + i * 0.4 : 200 + Math.sin((i + 1) * 0.5) * 12 + i * 0.7
    );
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          chart: {
            result: [
              {
                meta: { exchangeTimezoneName: isTw ? 'Asia/Taipei' : 'America/New_York' },
                timestamp: timestamps,
                indicators: { adjclose: [{ adjclose: closes }], quote: [{ close: closes }] },
              },
            ],
          },
        };
      },
    };
  };

  try {
    const res = await updateCorrelationsFile({
      dataJsPath: path.join(ROOT_DIR, 'js', 'data.js'),
      correlationsJsPath: outPath,
      windowDays: 90,
      fetchImpl: mockFetch,
      sleepFn: async () => {},
      concurrency: 10,
    });

    assert.equal(res.written, true);
    assert.equal(res.failedTickers.length, 0);
    assert.equal(res.meta.summary.computedCompanies, COMPANIES.length);
    assert.equal(res.meta.summary.computedLinks, LINKS.length);

    const written = await fs.readFile(outPath, 'utf8');
    assert.ok(written.includes('export const CORRELATION_META ='));
    assert.ok(written.includes('export const LINK_CORRELATIONS ='));
    assert.ok(written.includes('export const COMPANY_CORRELATIONS ='));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('update-correlations.mjs CLI supports --help', async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    path.join(ROOT_DIR, 'scripts', 'update-correlations.mjs'),
    '--help',
  ]);
  assert.ok(stdout.includes('Historical Return Correlation Updater'));
  assert.ok(stdout.includes('--window'));
});
