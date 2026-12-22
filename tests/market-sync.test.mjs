import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  COMPANIES,
  LINKS,
  MARKET_META,
  SCENARIOS,
  VALUATION_COLORS,
  computeValuationPrices,
} from '../js/data.js';
import marketApiHandler, { config as marketApiConfig } from '../netlify/edge-functions/market-api.js';
import {
  fetchAllMarketQuotes,
  fetchCompanyQuote,
  fetchTwseMisBatch,
  fetchUsdTwdRate,
  getTwseMisChannels,
  hasMarketDataChanged,
  parseGoogleFinanceHtml,
  parseTwseMisPrice,
  toTwseMisChannel,
  toYahooSymbol,
  updateDataFile,
} from '../scripts/lib/quote-fetcher.mjs';
import {
  getNpxInvocation,
  parseArgs as parseUpdateArgs,
  runNetlifyDeploy,
} from '../scripts/update-prices.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_JS_PATH = path.join(ROOT_DIR, 'js', 'data.js');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

async function findChromePath() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function makeTextResponse(body, status = 200, contentType = 'text/html; charset=utf-8') {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType },
  });
}

function makeYahooChartPayload(price) {
  return {
    chart: {
      result: [
        {
          meta: {
            regularMarketPrice: price,
            chartPreviousClose: price * 0.99,
          },
        },
      ],
      error: null,
    },
  };
}

function makeGoogleFinanceHtml(symbol, price, decoyTopBarPrice = 1091.91) {
  const ds2Payload = [[[[[symbol, 'NASDAQ'], 'Mock Company', null, null, 'USD', [price, 1.2, 0.8]]]]];
  return `<!doctype html>
<html>
<body>
  <div class="top-bar"><span jsname="Pdsbrc">${decoyTopBarPrice}</span></div>
  <script>AF_initDataCallback({key: 'ds:0', hash: '1', data:[[["INDEX", ${decoyTopBarPrice}]]], sideChannel: {}});</script>
  <script>AF_initDataCallback({key: 'ds:2', hash: '2', data:${JSON.stringify(ds2Payload)}, sideChannel: {}});</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// 1. Live js/data.js Schema & Integrity Tests
// ---------------------------------------------------------------------------
test('js/data.js exports valid syntax, 65 companies (38 US / 27 TW), MARKET_META, and >=95 LINKS', async () => {
  const { stderr } = await execFileAsync(process.execPath, ['--check', DATA_JS_PATH]);
  assert.equal(stderr, '');

  assert.equal(COMPANIES.length, 65);
  assert.equal(COMPANIES.filter((c) => c.market === 'US').length, 38);
  assert.equal(COMPANIES.filter((c) => c.market === 'TW').length, 27);
  assert.ok(COMPANIES.some((c) => c.id === '2308' && c.ticker === '2308.TW'), 'Expected Delta Electronics (2308.TW)');
  assert.ok(COMPANIES.some((c) => c.id === '8046' && c.ticker === '8046.TW'), 'Expected Nan Ya PCB (8046.TW)');
  assert.ok(LINKS.length >= 95, `Expected >=95 links, got ${LINKS.length}`);
  assert.ok(SCENARIOS.normal && SCENARIOS.ai_boom && SCENARIOS.slowdown);
  assert.ok(VALUATION_COLORS.expensive && VALUATION_COLORS.fair && VALUATION_COLORS.cheap);

  assert.ok(MARKET_META && typeof MARKET_META === 'object');
  assert.ok(!Number.isNaN(Date.parse(MARKET_META.updatedAt)), 'MARKET_META.updatedAt must be valid ISO date');
  assert.equal(MARKET_META.timezone, 'Asia/Taipei');
  assert.ok(typeof MARKET_META.usdTwdRate === 'number' && MARKET_META.usdTwdRate > 0);

  const seenIds = new Set();
  const seenTickers = new Set();
  for (const c of COMPANIES) {
    assert.ok(!seenIds.has(c.id), `Duplicate company id: ${c.id}`);
    assert.ok(!seenTickers.has(c.ticker), `Duplicate company ticker: ${c.ticker}`);
    seenIds.add(c.id);
    seenTickers.add(c.ticker);

    assert.ok(typeof c.price === 'number' && Number.isFinite(c.price) && c.price > 0, `${c.ticker} price > 0`);
    assert.ok(typeof c.priceUSD === 'number' && Number.isFinite(c.priceUSD) && c.priceUSD > 0, `${c.ticker} priceUSD > 0`);
    assert.ok(typeof c.pe === 'number' && c.pe > 0);
    assert.ok(typeof c.fairPE === 'number' && c.fairPE > 0);
    assert.ok(['expensive', 'fair', 'cheap'].includes(c.valuation));
    assert.equal(typeof c.buySignal, 'boolean');

    if (c.market === 'US') {
      assert.equal(c.price, c.priceUSD, `${c.ticker} US price === priceUSD`);
    } else {
      assert.ok(['tse', 'otc'].includes(c.twExchange), `${c.ticker} must specify twExchange ('tse'|'otc')`);
      if (MARKET_META.fxSource !== 'baseline') {
        const tickerStatus = MARKET_META.tickers?.[c.ticker]?.status;
        if (tickerStatus !== 'retained_last_known') {
          const expectedUsd = c.price / MARKET_META.usdTwdRate;
          const relDiff = Math.abs(c.priceUSD - expectedUsd) / expectedUsd;
          assert.ok(
            relDiff <= 0.01,
            `${c.ticker} priceUSD (${c.priceUSD}) must be within 1% of ${expectedUsd.toFixed(4)}`
          );
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Parser & Symbol Mapping Unit Tests
// ---------------------------------------------------------------------------
test('toYahooSymbol maps TPEx OTC 6488.TW to 6488.TWO and parseGoogleFinanceHtml ignores top index bar and mismatched ds:2 symbol', () => {
  assert.equal(toYahooSymbol('6488.TW'), '6488.TWO');
  assert.equal(toYahooSymbol('2330.TW'), '2330.TW');
  assert.equal(toYahooSymbol('NVDA'), 'NVDA');

  const html = makeGoogleFinanceHtml('NVDA', 151.72, 1091.91);
  assert.equal(parseGoogleFinanceHtml(html, ['NVDA']), 151.72);

  // Regression test for Bug #4: ds:2 holds .DJI while NVDA is in ds:5
  const djiPayload = [[[[['.DJI', 'INDEXDJX'], 'Dow Jones', null, null, 'USD', [44000.12, 10.0, 0.02]]]]];
  const nvdaPayload = [[[[['NVDA', 'NASDAQ'], 'NVIDIA', null, null, 'USD', [166.77, 2.1, 1.28]]]]];
  const shiftedHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(djiPayload)}, sideChannel: {}});</script>
    <script>AF_initDataCallback({key: 'ds:5', hash: '2', data:${JSON.stringify(nvdaPayload)}, sideChannel: {}});</script>
  </body></html>`;
  assert.equal(parseGoogleFinanceHtml(shiftedHtml, ['NVDA']), 166.77);

  // If ds:2 does not match expected symbol and no fallback matches, throw instead of returning .DJI
  const onlyDjiHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(djiPayload)}, sideChannel: {}});</script>
  </body></html>`;
  assert.throws(() => parseGoogleFinanceHtml(onlyDjiHtml, ['NVDA']), /Could not locate valid quote price/);
});

test('parseGoogleFinanceHtml & fetchUsdTwdRate enforce strict node[0] tuple matching for FX pairs, short tickers, and .TW suffixes', async () => {
  // Case (a): .DJI with node[4]==='USD' in ds:2 + USD-TWD in ds:3
  const djiPayload = [[[[['.DJI', 'INDEXDJX'], 'Dow Jones Industrial Average', null, null, 'USD', [44000.12, 10, 0.02]]]]];
  const usdEtfPayload = [[[[['USD', 'NYSEARCA'], 'ProShares Ultra Semiconductors', null, null, 'USD', [55.25, 0.5, 0.9]]]]];
  const fxPayload = [[[[['USD', 'TWD'], 'USD / TWD', null, null, 'TWD', [32.875, 0.05, 0.15]]]]];
  const fxShiftedHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(djiPayload)}, sideChannel: {}});</script>
    <script>AF_initDataCallback({key: 'ds:3', hash: '2', data:${JSON.stringify(fxPayload)}, sideChannel: {}});</script>
  </body></html>`;
  assert.equal(parseGoogleFinanceHtml(fxShiftedHtml, ['USD-TWD']), 32.875);
  assert.equal(parseGoogleFinanceHtml(fxShiftedHtml, ['USD/TWD']), 32.875);
  assert.equal(parseGoogleFinanceHtml(fxShiftedHtml, ['USD', 'TWD']), 32.875);

  // Even if ds:2 has a US ETF literally named USD on NYSEARCA, FX pair matching requires [USD, TWD]
  const fxWithUsdEtfHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(usdEtfPayload)}, sideChannel: {}});</script>
    <script>AF_initDataCallback({key: 'ds:3', hash: '2', data:${JSON.stringify(fxPayload)}, sideChannel: {}});</script>
  </body></html>`;
  assert.equal(parseGoogleFinanceHtml(fxWithUsdEtfHtml, ['USD-TWD']), 32.875);
  assert.equal(parseGoogleFinanceHtml(fxWithUsdEtfHtml, ['USD', 'TWD']), 32.875);

  const fxRes = await fetchUsdTwdRate({
    priorRate: 32.0,
    maxRetries: 0,
    baseDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      if (String(url).includes('finance.yahoo.com')) {
        return makeTextResponse('yahoo down', 500);
      }
      if (String(url).includes('google.com/finance/quote/USD-TWD')) {
        return makeTextResponse(fxShiftedHtml);
      }
      return makeTextResponse('not found', 404);
    },
  });
  assert.equal(fxRes.source, 'google');
  assert.equal(fxRes.rate, 32.875);

  // Case (b): CHTR "Charter Communications" in ds:2 must NOT match short ticker 'MU' in ds:5
  const chtrPayload = [[[[['CHTR', 'NASDAQ'], 'Charter Communications', null, null, 'USD', [350.0, 1.0, 0.3]]]]];
  const muPayload = [[[[['MU', 'NASDAQ'], 'Micron Technology', null, null, 'USD', [112.5, 1.0, 1.0]]]]];
  const muShiftedHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(chtrPayload)}, sideChannel: {}});</script>
    <script>AF_initDataCallback({key: 'ds:5', hash: '2', data:${JSON.stringify(muPayload)}, sideChannel: {}});</script>
  </body></html>`;
  assert.equal(parseGoogleFinanceHtml(muShiftedHtml, ['MU']), 112.5);

  // Case (c): 2330.TW direct lookup against Google Finance node[0] = ['2330', 'TPE']
  const tsmcPayload = [[[[['2330', 'TPE'], 'TSMC', null, null, 'TWD', [1095, 10, 0.92]]]]];
  const tsmcHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(tsmcPayload)}, sideChannel: {}});</script>
  </body></html>`;
  assert.equal(parseGoogleFinanceHtml(tsmcHtml, ['2330.TW']), 1095);

  const tsmcCompany = COMPANIES.find((c) => c.id === '2330');
  const twQuoteRes = await fetchCompanyQuote(tsmcCompany, {
    maxRetries: 0,
    baseDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      if (String(url).includes('finance.yahoo.com')) {
        return makeTextResponse('yahoo down', 500);
      }
      if (String(url).includes('google.com/finance/quote/2330:TPE')) {
        return makeTextResponse(tsmcHtml);
      }
      return makeTextResponse('not found', 404);
    },
  });
  assert.equal(twQuoteRes.source, 'google');
  assert.equal(twQuoteRes.status, 'fallback_google');
  assert.equal(twQuoteRes.price, 1095);
});

test('TW stocks prioritize official TWSE/TPEx MIS pricing over Yahoo/Google with ordered fallback when MIS fails', async () => {
  // Symbol & channel mapping honors twExchange ('tse' vs 'otc')
  assert.equal(toYahooSymbol('5274.TW'), '5274.TWO');
  assert.equal(toYahooSymbol('3324.TW'), '3324.TWO');
  assert.equal(toTwseMisChannel({ ticker: '2330.TW', twExchange: 'tse' }), 'tse_2330.tw');
  assert.equal(toTwseMisChannel({ ticker: '5274.TW', twExchange: 'otc' }), 'otc_5274.tw');
  assert.deepEqual(getTwseMisChannels({ ticker: '5274.TW', twExchange: 'otc' }), [
    'otc_5274.tw',
    'tse_5274.tw',
  ]);

  // parseTwseMisPrice: prefers positive z, falls back to y when z === '-', then best bid/ask midpoint
  assert.equal(
    parseTwseMisPrice({ msgArray: [{ c: '2330', z: '1085.00', y: '1070.00' }] }, '2330'),
    1085
  );
  assert.equal(
    parseTwseMisPrice({ msgArray: [{ c: '2330', z: '-', y: '1070.00' }] }, '2330'),
    1070
  );
  assert.equal(
    parseTwseMisPrice(
      { msgArray: [{ c: '5274', z: '-', y: '-', b: '4100.00_4095.00_', a: '4120.00_4125.00_' }] },
      '5274'
    ),
    4110
  );

  const tsmc = COMPANIES.find((c) => c.id === '2330');
  const aspeed = COMPANIES.find((c) => c.id === '5274');
  assert.ok(tsmc && aspeed);

  // 1. TWSE MIS succeeds -> must return twse_mis/updated and NEVER call Yahoo or Google
  const calledUrls = [];
  const misPrimaryRes = await fetchCompanyQuote(tsmc, {
    maxRetries: 0,
    baseDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      const u = String(url);
      calledUrls.push(u);
      if (u.includes('mis.twse.com.tw') && u.includes('tse_2330.tw')) {
        return makeJsonResponse({ msgArray: [{ c: '2330', z: '-', y: '1090.00' }] });
      }
      if (u.includes('finance.yahoo.com')) {
        return makeJsonResponse(makeYahooChartPayload(999.99));
      }
      return makeTextResponse('not found', 404);
    },
  });
  assert.equal(misPrimaryRes.source, 'twse_mis');
  assert.equal(misPrimaryRes.status, 'updated');
  assert.equal(misPrimaryRes.price, 1090);
  assert.ok(
    calledUrls.every((u) => u.includes('mis.twse.com.tw')),
    `Expected only TWSE MIS calls when MIS succeeds, got ${JSON.stringify(calledUrls)}`
  );

  // 2. Batch TWSE/TPEx MIS helper returns both tse and otc prices
  const batchMap = await fetchTwseMisBatch([tsmc, aspeed], {
    maxRetries: 0,
    baseDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('mis.twse.com.tw') && u.includes('tse_2330.tw') && u.includes('otc_5274.tw')) {
        return makeJsonResponse({
          msgArray: [
            { c: '2330', z: '1100.00', y: '1090.00' },
            { c: '5274', z: '-', y: '4250.00' },
          ],
        });
      }
      return makeTextResponse('not found', 404);
    },
  });
  assert.equal(batchMap.get('2330'), 1100);
  assert.equal(batchMap.get('5274'), 4250);

  // 3. TWSE MIS fails for OTC stock 5274.TW -> falls back to Yahoo Finance 5274.TWO (status: fallback_yahoo)
  const fallbackYahooRes = await fetchCompanyQuote(aspeed, {
    maxRetries: 0,
    baseDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('mis.twse.com.tw')) {
        return makeTextResponse('mis unavailable', 503);
      }
      if (u.includes('finance.yahoo.com') && u.includes('5274.TWO')) {
        return makeJsonResponse(makeYahooChartPayload(4180.5));
      }
      return makeTextResponse('not found', 404);
    },
  });
  assert.equal(fallbackYahooRes.source, 'yahoo');
  assert.equal(fallbackYahooRes.status, 'fallback_yahoo');
  assert.equal(fallbackYahooRes.price, 4180.5);
  assert.ok(fallbackYahooRes.errors.some((e) => e.includes('twse_mis')));

  // 4. Both TWSE MIS and Yahoo fail -> falls back to Google Finance (5274:TPE)
  const aspeedPayload = [[[[['5274', 'TPE'], 'ASPEED', null, null, 'TWD', [4195, 15, 0.36]]]]];
  const aspeedHtml = `<!doctype html><html><body>
    <script>AF_initDataCallback({key: 'ds:2', hash: '1', data:${JSON.stringify(aspeedPayload)}, sideChannel: {}});</script>
  </body></html>`;
  const fallbackGoogleRes = await fetchCompanyQuote(aspeed, {
    maxRetries: 0,
    baseDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('mis.twse.com.tw') || u.includes('finance.yahoo.com')) {
        return makeTextResponse('upstream error', 503);
      }
      if (u.includes('google.com/finance/quote/5274:TPE')) {
        return makeTextResponse(aspeedHtml);
      }
      return makeTextResponse('not found', 404);
    },
  });
  assert.equal(fallbackGoogleRes.source, 'google');
  assert.equal(fallbackGoogleRes.status, 'fallback_google');
  assert.equal(fallbackGoogleRes.price, 4195);
});

// ---------------------------------------------------------------------------
// 3. Mocked Full Success + Safe Atomic js/data.js Update Tests
// ---------------------------------------------------------------------------
test('updateDataFile updates all 65 prices & MARKET_META atomically while preserving pe, fairPE, valuation, buySignal, twExchange, and >=95 LINKS', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stock-city-data-'));
  const tmpDataPath = path.join(tmpDir, 'data.js');
  await fs.copyFile(DATA_JS_PATH, tmpDataPath);

  const mockFxRate = 32.85;
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('TWD%3DX') || u.includes('TWD=X')) {
      return makeJsonResponse(makeYahooChartPayload(mockFxRate));
    }
    if (u.includes('mis.twse.com.tw/stock/api/getStockInfo.jsp')) {
      const parsed = new URL(u);
      const exCh = parsed.searchParams.get('ex_ch') || '';
      const msgArray = exCh
        .split('|')
        .filter(Boolean)
        .map((ch) => {
          const m = ch.match(/^(?:tse|otc)_(\d+)\.tw$/i);
          const code = m ? m[1] : '2330';
          if (code === '6488') {
            return { c: '6488', z: '425.50', y: '420.00' };
          }
          const numCode = Number(code);
          const price = Math.max(50, (numCode % 1500) + 12.34);
          return { c: code, z: '-', y: price.toFixed(2) };
        });
      return makeJsonResponse({ msgArray });
    }
    const match = u.match(/\/v8\/finance\/chart\/([^?]+)/);
    if (match) {
      const sym = decodeURIComponent(match[1]);
      if (sym === '6488.TWO') {
        return makeJsonResponse(makeYahooChartPayload(425.5));
      }
      if (sym === '6488.TW') {
        return makeJsonResponse({ chart: { result: null, error: { code: 'Not Found' } } }, 404);
      }
      if (sym.endsWith('.TW') || sym.endsWith('.TWO')) {
        const code = Number(sym.replace(/\.TWO?$/, ''));
        return makeJsonResponse(makeYahooChartPayload(Math.max(50, (code % 1500) + 12.34)));
      }
      return makeJsonResponse(makeYahooChartPayload(188.45));
    }
    return makeTextResponse('Not Found', 404);
  };

  try {
    const fixedNow = () => new Date('2026-12-03T01:00:00.000Z');
    const result = await updateDataFile({
      dataJsPath: tmpDataPath,
      fetchImpl: mockFetch,
      nowFn: fixedNow,
      sleepFn: async () => {},
      baseDelayMs: 0,
    });

    assert.equal(result.marketMeta.updatedAt, '2026-12-03T01:00:00.000Z');
    assert.equal(result.marketMeta.usdTwdRate, mockFxRate);
    assert.equal(result.marketMeta.fxSource, 'yahoo');
    assert.equal(result.marketMeta.summary.total, 65);
    assert.equal(result.marketMeta.summary.updated, 65);
    assert.equal(result.marketMeta.summary.primary, 65);
    assert.equal(result.marketMeta.summary.retained, 0);

    const updatedMod = await import(`${pathToFileURL(tmpDataPath).href}?t=${Date.now()}`);
    assert.equal(updatedMod.COMPANIES.length, 65);
    assert.equal(typeof updatedMod.computeValuationPrices, 'function');
    assert.ok(updatedMod.LINKS.length >= 95);
    assert.deepEqual(updatedMod.LINKS, LINKS);
    assert.deepEqual(updatedMod.SCENARIOS, SCENARIOS);
    assert.deepEqual(updatedMod.VALUATION_COLORS, VALUATION_COLORS);

    const gwf = updatedMod.getCompanyById('6488');
    assert.equal(gwf.price, 425.5);
    assert.equal(gwf.priceUSD, Number((425.5 / mockFxRate).toFixed(2)));
    assert.deepEqual(
      {
        fairPrice: gwf.fairPrice,
        targetPrice: gwf.targetPrice,
        targetPriceUSD: gwf.targetPriceUSD,
        upsidePct: gwf.upsidePct,
        cheapBuyPrice: gwf.cheapBuyPrice,
        cheapBuyPriceUSD: gwf.cheapBuyPriceUSD,
        pullbackPct: gwf.pullbackPct,
      },
      updatedMod.computeValuationPrices(gwf)
    );
    assert.equal(result.marketMeta.tickers['6488.TW'].source, 'twse_mis');
    assert.equal(result.marketMeta.tickers['2330.TW'].source, 'twse_mis');
    assert.equal(result.marketMeta.tickers.NVDA.source, 'yahoo');

    for (let i = 0; i < COMPANIES.length; i += 1) {
      const before = COMPANIES[i];
      const after = updatedMod.COMPANIES[i];
      assert.equal(after.pe, before.pe);
      assert.equal(after.fairPE, before.fairPE);
      assert.equal(after.valuation, before.valuation);
      assert.equal(after.buySignal, before.buySignal);
      assert.equal(after.buyReason, before.buyReason);
      assert.equal(after.twExchange, before.twExchange);
      if (after.market === 'TW') {
        const expectedUsd = after.price / mockFxRate;
        assert.ok(Math.abs(after.priceUSD - expectedUsd) / expectedUsd <= 0.01);
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Fallback & Partial-Failure Tests
// ---------------------------------------------------------------------------
test('fetchAllMarketQuotes falls back across TWSE MIS / Yahoo / Google / ER-API and retains failed subset without aborting', async () => {
  const mockFetch = async (url) => {
    const u = String(url);

    // FX: Yahoo 429, Google 500, open.er-api succeeds with 33.15
    if (u.includes('TWD=X') || u.includes('TWD%3DX')) {
      return makeTextResponse('rate limited', 429);
    }
    if (u.includes('google.com/finance/quote/USD-TWD')) {
      return makeTextResponse('error', 500);
    }
    if (u.includes('open.er-api.com/v6/latest/USD')) {
      return makeJsonResponse({ result: 'success', rates: { TWD: 33.15 } });
    }

    // AAPL & 2317.TW: total outage across all sources -> must retain prior price & priceUSD
    if (u.includes('AAPL') || (u.includes('2317') && !u.includes('|'))) {
      return makeTextResponse('service unavailable', 503);
    }

    // TWSE/TPEx MIS batch or single: omit 2317 (total outage) and 6488 (fallback to Yahoo)
    if (u.includes('mis.twse.com.tw/stock/api/getStockInfo.jsp')) {
      const parsed = new URL(u);
      const exCh = parsed.searchParams.get('ex_ch') || '';
      const channels = exCh.split('|').filter(Boolean);
      const msgArray = [];
      for (const ch of channels) {
        const m = ch.match(/^(?:tse|otc)_(\d+)\.tw$/i);
        const code = m ? m[1] : null;
        if (!code || code === '2317' || code === '6488') continue;
        msgArray.push({ c: code, z: '500.00', y: '495.00' });
      }
      return makeJsonResponse({ msgArray });
    }

    // NVDA: Yahoo 429 -> Google Finance ds:2 succeeds with 162.35
    if (u.includes('finance.yahoo.com') && u.includes('/NVDA?')) {
      return makeTextResponse('rate limited', 429);
    }
    if (u.includes('google.com/finance/quote/NVDA:NASDAQ')) {
      return makeTextResponse(makeGoogleFinanceHtml('NVDA', 162.35));
    }

    // 6488.TW: TWSE MIS omitted -> Yahoo 6488.TWO succeeds with 440.5
    if (u.includes('finance.yahoo.com') && u.includes('6488.TWO')) {
      return makeJsonResponse(makeYahooChartPayload(440.5));
    }

    // Remaining US tickers succeed on Yahoo primary
    const match = u.match(/\/v8\/finance\/chart\/([^?]+)/);
    if (match) {
      const sym = decodeURIComponent(match[1]);
      if (sym.endsWith('.TW') || sym.endsWith('.TWO')) {
        return makeTextResponse('service unavailable', 503);
      }
      return makeJsonResponse(makeYahooChartPayload(250));
    }

    return makeTextResponse('Not Found', 404);
  };

  const aaplBefore = COMPANIES.find((c) => c.id === 'AAPL');
  const foxconnBefore = COMPANIES.find((c) => c.id === '2317');

  const result = await fetchAllMarketQuotes({
    companies: COMPANIES,
    priorMarketMeta: MARKET_META,
    fetchImpl: mockFetch,
    nowFn: () => new Date('2026-12-03T02:00:00.000Z'),
    sleepFn: async () => {},
    maxRetries: 1,
    baseDelayMs: 0,
    logger: { warn: () => {}, log: () => {} },
  });

  const { marketMeta, quotesById } = result;
  assert.equal(marketMeta.updatedAt, '2026-12-03T02:00:00.000Z');
  assert.equal(marketMeta.usdTwdRate, 33.15);
  assert.equal(marketMeta.fxSource, 'er-api');
  assert.equal(marketMeta.summary.total, 65);
  assert.equal(marketMeta.summary.retained, 2);
  assert.equal(marketMeta.summary.updated, 63);
  assert.equal(marketMeta.summary.fallback, 2);
  assert.equal(marketMeta.summary.primary, 61);

  // Google fallback check (US)
  assert.equal(quotesById.NVDA.price, 162.35);
  assert.equal(quotesById.NVDA.status, 'fallback_google');
  assert.equal(marketMeta.tickers.NVDA.source, 'google');

  // Yahoo fallback check when TWSE MIS fails (TW)
  assert.equal(quotesById['6488'].price, 440.5);
  assert.equal(quotesById['6488'].status, 'fallback_yahoo');
  assert.equal(marketMeta.tickers['6488.TW'].source, 'yahoo');
  assert.equal(quotesById['6488'].priceUSD, Number((440.5 / 33.15).toFixed(2)));

  // Retained subset check
  assert.equal(quotesById.AAPL.price, aaplBefore.price);
  assert.equal(quotesById.AAPL.priceUSD, aaplBefore.priceUSD);
  assert.equal(quotesById.AAPL.status, 'retained_last_known');
  assert.ok(marketMeta.tickers.AAPL.errors.length > 0);

  assert.equal(quotesById['2317'].price, foxconnBefore.price);
  assert.equal(quotesById['2317'].priceUSD, foxconnBefore.priceUSD);
  assert.equal(quotesById['2317'].status, 'retained_last_known');
  assert.ok(marketMeta.tickers['2317.TW'].errors.length > 0);

  // Remaining tickers still updated on primary (US=yahoo, TW=twse_mis)
  assert.equal(quotesById.MSFT.price, 250);
  assert.equal(marketMeta.tickers.MSFT.source, 'yahoo');
  assert.equal(quotesById['2330'].price, 500);
  assert.equal(marketMeta.tickers['2330.TW'].source, 'twse_mis');
});

// ---------------------------------------------------------------------------
// 5. /api/market Edge Function Handler Tests
// ---------------------------------------------------------------------------
test('/api/market Edge Function handles unfiltered, market, buyOnly, scenario, single-ticker, 404, and 1-hour CDN cache headers', async () => {
  assert.equal(marketApiConfig.path, '/api/market');
  assert.equal(marketApiConfig.cache, 'manual');

  const ctx = { server: { region: 'tpe' }, geo: { country: { code: 'TW' } } };

  // Unfiltered
  const resAll = await marketApiHandler(new Request('https://us-tw-stock-city.netlify.app/api/market'), ctx);
  assert.equal(resAll.status, 200);
  assert.match(resAll.headers.get('cache-control') || '', /s-maxage=3600/);
  assert.match(resAll.headers.get('netlify-cdn-cache-control') || '', /s-maxage=3600/);
  assert.equal(resAll.headers.get('netlify-vary'), 'query=market|buyOnly|scenario|ticker');

  const jsonAll = await resAll.json();
  assert.equal(jsonAll.updatedAt, MARKET_META.updatedAt);
  assert.equal(jsonAll.usdTwdRate, MARKET_META.usdTwdRate);
  assert.equal(jsonAll.companies.length, 65);
  assert.ok(jsonAll.links.length >= 95);

  // ?market=US & ?market=TW
  const resUs = await marketApiHandler(new Request('https://us-tw-stock-city.netlify.app/api/market?market=US'), ctx);
  const jsonUs = await resUs.json();
  assert.equal(jsonUs.companies.length, 38);
  assert.ok(jsonUs.companies.every((c) => c.market === 'US'));

  const resTw = await marketApiHandler(new Request('https://us-tw-stock-city.netlify.app/api/market?market=TW'), ctx);
  const jsonTw = await resTw.json();
  assert.equal(jsonTw.companies.length, 27);
  assert.ok(jsonTw.companies.every((c) => c.market === 'TW'));

  // ?buyOnly=true&scenario=ai_boom
  const resBuy = await marketApiHandler(
    new Request('https://us-tw-stock-city.netlify.app/api/market?buyOnly=true&scenario=ai_boom'),
    ctx
  );
  const jsonBuy = await resBuy.json();
  assert.equal(jsonBuy.scenario.id, 'ai_boom');
  assert.ok(jsonBuy.companies.length > 0 && jsonBuy.companies.every((c) => c.buySignal === true));

  // Single-ticker lookups: NVDA, PLTR, 2330.TW, 6488.TW, 5274.TW
  for (const ticker of ['NVDA', 'PLTR', '2330.TW', '6488.TW', '5274.TW']) {
    const resTicker = await marketApiHandler(
      new Request(`https://us-tw-stock-city.netlify.app/api/market?ticker=${encodeURIComponent(ticker)}`),
      ctx
    );
    assert.equal(resTicker.status, 200);
    const jsonTicker = await resTicker.json();
    assert.equal(jsonTicker.updatedAt, MARKET_META.updatedAt);
    assert.equal(jsonTicker.usdTwdRate, MARKET_META.usdTwdRate);
    assert.equal(jsonTicker.company.ticker, ticker);
  }

  // Unknown ticker -> 404
  const res404 = await marketApiHandler(
    new Request('https://us-tw-stock-city.netlify.app/api/market?ticker=UNKNOWN'),
    ctx
  );
  assert.equal(res404.status, 404);
});

test('computeValuationPrices and /api/market expose actionable targetPrice/cheapBuyPrice for all companies', async () => {
  const VALUATION_FIELDS = [
    'fairPrice',
    'targetPrice',
    'targetPriceUSD',
    'upsidePct',
    'cheapBuyPrice',
    'cheapBuyPriceUSD',
    'pullbackPct',
  ];

  // Direct unit checks on rounding rules (TWD < 100 -> 1 decimal, TWD >= 100 -> integer, USD -> 2 decimals)
  const twSmall = computeValuationPrices({
    price: 94.7,
    priceUSD: 2.87,
    currency: 'TWD',
    pe: 12,
    fairPE: 12.5,
    valuation: 'cheap',
    buySignal: true,
  });
  assert.equal(twSmall.fairPrice, 98.6);
  assert.equal(twSmall.targetPrice, 106); // 94.7 * 1.12 = 106.064 -> integer >= 100
  assert.ok(twSmall.upsidePct > 0);
  assert.equal(twSmall.cheapBuyPrice, null);
  assert.equal(twSmall.pullbackPct, null);

  const cheapOrBuyCompanies = COMPANIES.filter((c) => c.buySignal === true || c.valuation === 'cheap');
  const expensiveCompanies = COMPANIES.filter((c) => c.valuation === 'expensive' && !c.buySignal);
  const fairCompanies = COMPANIES.filter((c) => c.valuation === 'fair' && !c.buySignal);

  assert.ok(cheapOrBuyCompanies.length > 0, 'Expected at least 1 cheap/buySignal company');
  assert.ok(expensiveCompanies.length > 0, 'Expected at least 1 expensive company');
  assert.ok(fairCompanies.length > 0, 'Expected at least 1 fair company');

  for (const c of cheapOrBuyCompanies) {
    assert.ok(typeof c.fairPrice === 'number' && c.fairPrice > 0, `${c.ticker} fairPrice > 0`);
    assert.ok(typeof c.targetPrice === 'number' && c.targetPrice > c.price, `${c.ticker} targetPrice > price`);
    assert.ok(typeof c.targetPriceUSD === 'number' && c.targetPriceUSD > 0, `${c.ticker} targetPriceUSD > 0`);
    assert.ok(typeof c.upsidePct === 'number' && c.upsidePct > 0, `${c.ticker} upsidePct > 0`);
    assert.equal(c.cheapBuyPrice, null, `${c.ticker} cheapBuyPrice must be null`);
    assert.equal(c.cheapBuyPriceUSD, null, `${c.ticker} cheapBuyPriceUSD must be null`);
    assert.equal(c.pullbackPct, null, `${c.ticker} pullbackPct must be null`);
  }

  for (const c of expensiveCompanies) {
    assert.ok(typeof c.fairPrice === 'number' && c.fairPrice > 0, `${c.ticker} fairPrice > 0`);
    assert.ok(
      typeof c.cheapBuyPrice === 'number' && c.cheapBuyPrice > 0 && c.cheapBuyPrice < c.price,
      `${c.ticker} cheapBuyPrice in (0, price)`
    );
    assert.ok(
      typeof c.cheapBuyPriceUSD === 'number' && c.cheapBuyPriceUSD > 0,
      `${c.ticker} cheapBuyPriceUSD > 0`
    );
    assert.ok(typeof c.pullbackPct === 'number' && c.pullbackPct < 0, `${c.ticker} pullbackPct < 0`);
    assert.equal(c.targetPrice, null, `${c.ticker} targetPrice must be null`);
    assert.equal(c.targetPriceUSD, null, `${c.ticker} targetPriceUSD must be null`);
    assert.equal(c.upsidePct, null, `${c.ticker} upsidePct must be null`);
  }

  for (const c of fairCompanies) {
    assert.ok(typeof c.fairPrice === 'number' && c.fairPrice > 0, `${c.ticker} fairPrice > 0`);
    assert.ok(typeof c.targetPrice === 'number' && c.targetPrice > c.price, `${c.ticker} fair targetPrice > price`);
    assert.ok(typeof c.upsidePct === 'number' && c.upsidePct > 0, `${c.ticker} fair upsidePct > 0`);
    assert.ok(
      typeof c.cheapBuyPrice === 'number' && c.cheapBuyPrice > 0 && c.cheapBuyPrice < c.price,
      `${c.ticker} fair cheapBuyPrice in (0, price)`
    );
    assert.ok(typeof c.pullbackPct === 'number' && c.pullbackPct < 0, `${c.ticker} fair pullbackPct < 0`);
  }

  // Verify /api/market list and single-ticker responses expose all computed valuation price fields
  const ctx = { server: { region: 'tpe' }, geo: { country: { code: 'TW' } } };
  const listRes = await marketApiHandler(new Request('https://us-tw-stock-city.netlify.app/api/market'), ctx);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.companies.length, 65);
  for (const c of listJson.companies) {
    for (const field of VALUATION_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(c, field), `/api/market list ${c.ticker} missing ${field}`);
    }
  }

  for (const ticker of ['NVDA', '2330.TW', 'AAPL']) {
    const singleRes = await marketApiHandler(
      new Request(`https://us-tw-stock-city.netlify.app/api/market?ticker=${encodeURIComponent(ticker)}`),
      ctx
    );
    assert.equal(singleRes.status, 200);
    const singleJson = await singleRes.json();
    for (const field of VALUATION_FIELDS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(singleJson.company, field),
        `/api/market?ticker=${ticker} missing ${field}`
      );
    }
    assert.ok(singleJson.company.fairPrice > 0);
  }
});

// ---------------------------------------------------------------------------
// 6. Headless Chrome E2E Verification via Chrome DevTools Protocol (zero npm deps)
// ---------------------------------------------------------------------------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function startLocalTestServer({ apiOverride = null } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/api/market') {
        if (apiOverride) {
          const payload = await apiOverride();
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(payload));
          return;
        }
        const edgeRes = await marketApiHandler(
          new Request(reqUrl.toString(), { method: req.method }),
          { server: { region: 'local' }, geo: { country: { code: 'TW' } } }
        );
        const body = await edgeRes.text();
        res.writeHead(edgeRes.status, Object.fromEntries(edgeRes.headers.entries()));
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/e2e-hud.html') {
        const html = await fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');
        const localHtml = html
          .replace(/<link[^>]+fonts\.googleapis\.com[^>]*>\s*/g, '')
          .replace(/<link[^>]+fonts\.gstatic\.com[^>]*>\s*/g, '')
          .replace(/<script type="importmap">[\s\S]*?<\/script>/, '')
          .replace(
            /<script type="module" src="\.\/js\/main\.js"><\/script>/,
            `<script type="module">
              import { COMPANIES, MARKET_META, SCENARIOS, getLinksForScenario, getCompanyById } from './js/data.js';
              import { initUI } from './js/ui.js';
              const res = await fetch('/api/market', { cache: 'no-store' });
              const payload = await res.json();
              const incoming = new Map(payload.companies.map((c) => [c.id, c]));
              for (const comp of COMPANIES) {
                const fresh = incoming.get(comp.id);
                if (fresh) { comp.price = fresh.price; comp.priceUSD = fresh.priceUSD; }
              }
              const meta = { ...(MARKET_META || {}), ...(payload.marketMeta || {}), updatedAt: payload.updatedAt, usdTwdRate: payload.usdTwdRate };
              const ui = initUI({
                companies: COMPANIES,
                links: getLinksForScenario('normal'),
                scenarios: SCENARIOS,
                initialScenario: 'normal',
                marketMeta: meta,
                getCompanyById,
              });
              window.__HUD_SYNC_TEST__ = {
                COMPANIES,
                MARKET_META: meta,
                selectCompany: (id) => ui.showCompanyInspector(getCompanyById(id)),
              };
            </script>`
          );
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(localHtml);
        return;
      }

      const relPath = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(ROOT_DIR, relPath);
      if (!fullPath.startsWith(ROOT_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const content = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page evaluation error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function launchChromeOnce(url, fn, resolvedChromePath, devToolsTimeoutMs = 25000) {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stock-city-chrome-'));
  const chrome = spawn(
    resolvedChromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--mute-audio',
      '--disable-gpu',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  let cdp = null;
  try {
    const debugBase = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timeout = setTimeout(() => {
        const snippet = stderrBuf.trim().slice(-400);
        const err = new Error(
          `Chrome DevTools port timeout after ${devToolsTimeoutMs}ms${snippet ? `: ${snippet}` : ''}`
        );
        err.isChromeStartupError = true;
        reject(err);
      }, devToolsTimeoutMs);
      chrome.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timeout);
          resolve(m[1]);
        }
      });
      chrome.once('exit', (code) => {
        clearTimeout(timeout);
        const err = new Error(`Chrome exited early with code ${code}: ${stderrBuf.trim().slice(-400)}`);
        err.isChromeStartupError = true;
        reject(err);
      });
    });

    const parsedWs = new URL(debugBase);
    const listRes = await fetch(`http://${parsedWs.host}/json/list`);
    const targets = await listRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Missing Chrome page WebSocket debugger URL');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.send('Page.navigate', { url });

    // Wait up to 15s for window.__STOCK_CITY__ or window.__HUD_SYNC_TEST__
    const deadline = Date.now() + 15000;
    let ready = false;
    while (Date.now() < deadline) {
      ready = await cdp.evaluate(
        'Boolean((window.__STOCK_CITY__ && window.__STOCK_CITY__.COMPANIES?.length === 65) || (window.__HUD_SYNC_TEST__ && window.__HUD_SYNC_TEST__.COMPANIES?.length === 65))'
      );
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    return await fn(cdp, ready);
  } finally {
    cdp?.close();
    chrome.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 200));
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function launchChromeAndRun(url, fn, chromePath = null, { maxAttempts = 2 } = {}) {
  const resolvedChromePath = chromePath || (await findChromePath());
  if (!resolvedChromePath) {
    throw new Error('Chrome binary not found');
  }

  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await launchChromeOnce(url, fn, resolvedChromePath);
    } catch (err) {
      lastError = err;
      if (err?.isChromeStartupError && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

test('Headless Chrome loads 3D Stock City synced with /api/market with zero console/page errors', async (t) => {
  const chromePath = await findChromePath();
  if (!chromePath) {
    t.skip('Chrome/Chromium binary not found on this machine');
    return;
  }

  // Override /api/market with distinct verifiable prices to confirm UI syncs from /api/market (not only static data.js)
  const testTimestamp = '2026-12-03T04:00:00.000Z';
  const testFx = 33.1;
  const overriddenCompanies = COMPANIES.map((c) => {
    if (c.id === 'NVDA') return { ...c, price: 199.88, priceUSD: 199.88 };
    if (c.id === '2330') return { ...c, price: 1450, priceUSD: Number((1450 / testFx).toFixed(2)) };
    return c;
  });

  const { server, baseUrl } = await startLocalTestServer({
    apiOverride: () => ({
      updatedAt: testTimestamp,
      usdTwdRate: testFx,
      marketMeta: {
        updatedAt: testTimestamp,
        updatedAtTaipei: '2026-12-03 12:00:00 (Asia/Taipei)',
        usdTwdRate: testFx,
        fxSource: 'yahoo',
      },
      companies: overriddenCompanies,
    }),
  });

  try {
    await launchChromeAndRun(baseUrl, async (cdp, ready) => {
      const exceptions = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');
      const consoleErrors = cdp.events.filter(
        (e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error'
      );
      const logErrors = cdp.events.filter(
        (e) => e.method === 'Log.entryAdded' && e.params?.entry?.level === 'error'
      );
      const networkFailures = cdp.events.filter((e) => e.method === 'Network.loadingFailed');

      const offlineCdnError =
        networkFailures.some((e) =>
          /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_FAILED/i.test(
            e.params?.errorText || ''
          )
        ) ||
        logErrors.some((e) =>
          /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED/i.test(JSON.stringify(e.params))
        );

      if (!ready && offlineCdnError) {
        t.skip('Offline sandbox blocks external Three.js CDN (cdn.jsdelivr.net) fetch');
        return;
      }

      assert.equal(
        ready,
        true,
        `window.__STOCK_CITY__ should initialize (networkFailures=${JSON.stringify(networkFailures)}, logErrors=${JSON.stringify(logErrors)})`
      );
      assert.equal(exceptions.length, 0, `Expected 0 uncaught page exceptions, got ${JSON.stringify(exceptions)}`);
      assert.equal(consoleErrors.length, 0, `Expected 0 console.error calls, got ${JSON.stringify(consoleErrors)}`);
      assert.equal(logErrors.length, 0, `Expected 0 browser log errors, got ${JSON.stringify(logErrors)}`);

      const hudState = await cdp.evaluate(`(() => {
        const updated = document.getElementById('stat-updated-at');
        const fx = document.getElementById('stat-fx-rate');
        return {
          updatedText: updated?.textContent?.trim(),
          updatedAttr: updated?.dataset?.updatedAt,
          fxText: fx?.textContent?.trim(),
          nvdaPrice: window.__STOCK_CITY__.COMPANIES.find(c => c.id === 'NVDA')?.price,
          tsmcPrice: window.__STOCK_CITY__.COMPANIES.find(c => c.id === '2330')?.price,
        };
      })()`);

      assert.equal(hudState.updatedAttr, testTimestamp);
      assert.equal(hudState.fxText, '33.10');
      assert.equal(hudState.nvdaPrice, 199.88);
      assert.equal(hudState.tsmcPrice, 1450);

      // Select NVDA & 2330.TW via UI inspector and verify rendered prices match /api/market
      const nvdaInspector = await cdp.evaluate(`(() => {
        window.__STOCK_CITY__.selectCompany('NVDA', false);
        return document.getElementById('inspector-content')?.innerText || '';
      })()`);
      assert.match(nvdaInspector, /199\.88/);

      const tsmcInspector = await cdp.evaluate(`(() => {
        window.__STOCK_CITY__.selectCompany('2330', false);
        return document.getElementById('inspector-content')?.innerText || '';
      })()`);
      assert.match(tsmcInspector, /1,450/);
      assert.match(tsmcInspector, /43\.81/);
    });
  } finally {
    server.close();
  }
});

test('Headless Chrome renders index.html + js/ui.js synced with /api/market offline with zero console/page errors', async (t) => {
  const chromePath = await findChromePath();
  if (!chromePath) {
    t.skip('Chrome/Chromium binary not found on this machine');
    return;
  }

  const testTimestamp = '2026-12-03T05:00:00.000Z';
  const testFx = 32.75;
  const overriddenCompanies = COMPANIES.map((c) => {
    if (c.id === 'NVDA') return { ...c, price: 210.55, priceUSD: 210.55 };
    if (c.id === '2330') return { ...c, price: 1480, priceUSD: Number((1480 / testFx).toFixed(2)) };
    return c;
  });

  const { server, baseUrl } = await startLocalTestServer({
    apiOverride: () => ({
      updatedAt: testTimestamp,
      usdTwdRate: testFx,
      marketMeta: {
        updatedAt: testTimestamp,
        updatedAtTaipei: '2026-12-03 13:00:00 (Asia/Taipei)',
        usdTwdRate: testFx,
        fxSource: 'yahoo',
      },
      companies: overriddenCompanies,
    }),
  });

  try {
    await launchChromeAndRun(`${baseUrl}/e2e-hud.html`, async (cdp, ready) => {
      assert.equal(ready, true, 'window.__HUD_SYNC_TEST__ should initialize');

      const exceptions = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');
      const consoleErrors = cdp.events.filter(
        (e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error'
      );
      assert.equal(exceptions.length, 0, `Expected 0 uncaught page exceptions, got ${JSON.stringify(exceptions)}`);
      assert.equal(consoleErrors.length, 0, `Expected 0 console.error calls, got ${JSON.stringify(consoleErrors)}`);

      const hud = await cdp.evaluate(`(() => {
        const updated = document.getElementById('stat-updated-at');
        const fx = document.getElementById('stat-fx-rate');
        const pillRect = document.getElementById('stat-sync-pill')?.getBoundingClientRect();
        window.__HUD_SYNC_TEST__.selectCompany('NVDA');
        const nvdaText = document.getElementById('inspector-content')?.innerText || '';
        window.__HUD_SYNC_TEST__.selectCompany('2330');
        const tsmcText = document.getElementById('inspector-content')?.innerText || '';
        return {
          updatedAttr: updated?.dataset?.updatedAt,
          updatedText: updated?.textContent?.trim(),
          fxText: fx?.textContent?.trim(),
          pillVisible: Boolean(pillRect && pillRect.width > 0 && pillRect.height > 0),
          nvdaText,
          tsmcText,
        };
      })()`);

      assert.equal(hud.updatedAttr, testTimestamp);
      assert.match(hud.updatedText, /12\/03 13:00/);
      assert.equal(hud.fxText, '32.75');
      assert.equal(hud.pillVisible, true, 'Sync pill must be visible on 1280x720 desktop');
      assert.match(hud.nvdaText, /210\.55/);
      assert.match(hud.tsmcText, /1,480/);
      assert.match(hud.tsmcText, /45\.19/);

      // Regression test for Bug #3: .hud-topbar must NEVER overlap #control-panel or #inspector-drawer
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1280, height: 720 },
        { width: 1024, height: 768 },
      ]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        const layout = await cdp.evaluate(`(() => {
          const topbar = document.querySelector('.hud-topbar').getBoundingClientRect();
          const panel = document.getElementById('control-panel').getBoundingClientRect();
          const drawer = document.getElementById('inspector-drawer').getBoundingClientRect();
          const pill = document.getElementById('stat-sync-pill').getBoundingClientRect();
          return {
            topbarBottom: topbar.bottom,
            topbarHeight: topbar.height,
            panelTop: panel.top,
            drawerTop: drawer.top,
            pillVisible: pill.width > 0 && pill.height > 0,
          };
        })()`);
        assert.equal(layout.pillVisible, true, `Sync pill must be visible at ${vp.width}x${vp.height}`);
        assert.ok(
          layout.topbarBottom <= layout.panelTop,
          `Topbar bottom (${layout.topbarBottom}) must be <= control-panel top (${layout.panelTop}) at ${vp.width}x${vp.height}`
        );
        assert.ok(
          layout.topbarBottom <= layout.drawerTop,
          `Topbar bottom (${layout.topbarBottom}) must be <= inspector-drawer top (${layout.drawerTop}) at ${vp.width}x${vp.height}`
        );
        if (vp.width >= 1280) {
          assert.ok(
            layout.topbarHeight <= 64,
            `Topbar should remain compact single-row at ${vp.width}x${vp.height}, got height=${layout.topbarHeight}`
          );
        }
      }
    });
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Automation CLI & PowerShell Runner Regression Tests (Bugs #1 & #2)
// ---------------------------------------------------------------------------
test('update-prices.mjs CLI supports --help, --require-deploy, and Windows cmd.exe npx invocation without EINVAL', async () => {
  const helpParsed = parseUpdateArgs(['node', 'scripts/update-prices.mjs', '--help']);
  assert.equal(helpParsed.help, true);

  const reqDeployParsed = parseUpdateArgs(['node', 'scripts/update-prices.mjs', '--require-deploy']);
  assert.equal(reqDeployParsed.deploy, true);
  assert.equal(reqDeployParsed.requireDeploy, true);

  const winInv = getNpxInvocation(['--version'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  });
  assert.equal(winInv.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(winInv.args, ['/d', '/s', '/c', 'npx.cmd', '--version']);
  assert.equal(winInv.options.shell, false);

  if (process.platform === 'win32') {
    const res = spawnSync(winInv.command, winInv.args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...winInv.options,
    });
    assert.equal(res.error, undefined);
    assert.equal(res.status, 0);
  }

  // Verify runNetlifyDeploy does not fail with EINVAL on skipped CLI
  const skipped = runNetlifyDeploy({
    spawnSyncImpl: () => ({ status: 1, stdout: '', stderr: 'not found' }),
  });
  assert.equal(skipped.status, 'skipped_no_cli');
  assert.equal(skipped.ok, false);

  // Verify --help exits 0 and prints usage without fetching
  const helpRes = await execFileAsync(process.execPath, [
    path.join(ROOT_DIR, 'scripts', 'update-prices.mjs'),
    '--help',
  ]);
  assert.match(helpRes.stdout, /--require-deploy/);
  assert.match(helpRes.stdout, /--help/);

  // Verify --require-deploy exits non-zero when deploy is skipped
  let reqDeployFailed = null;
  try {
    await execFileAsync(process.execPath, [
      path.join(ROOT_DIR, 'scripts', 'update-prices.mjs'),
      '--dry-run',
      '--require-deploy',
      '--json',
    ]);
  } catch (err) {
    reqDeployFailed = err;
  }
  assert.ok(reqDeployFailed, 'Expected --require-deploy with skipped deploy to exit non-zero');
  assert.equal(reqDeployFailed.code, 1);
  const reqDeployJson = JSON.parse(reqDeployFailed.stdout);
  assert.equal(reqDeployJson.ok, false);
  assert.equal(reqDeployJson.deploy.status, 'skipped_dry_run');
});

test('updateDataFile skips writing js/data.js when prices and FX are unchanged unless forceWrite is enabled', async () => {
  assert.equal(parseUpdateArgs(['node', 'scripts/update-prices.mjs', '--force']).force, true);
  assert.equal(parseUpdateArgs(['node', 'scripts/update-prices.mjs']).force, false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stock-city-nochange-'));
  const tmpDataPath = path.join(tmpDir, 'data.js');
  try {
    const baselineText = await fs.readFile(DATA_JS_PATH, 'utf8');
    await fs.writeFile(tmpDataPath, baselineText, 'utf8');

    const baselineFx = Number(MARKET_META.usdTwdRate);
    const byYahooSymbol = new Map(COMPANIES.map((c) => [toYahooSymbol(c), c]));

    const unchangedFetch = async (url) => {
      const u = String(url);
      if (u.includes('mis.twse.com.tw')) {
        return makeJsonResponse({ msgArray: [] });
      }
      if (u.includes('TWD%3DX') || u.includes('TWD=X')) {
        return makeJsonResponse({
          chart: { result: [{ meta: { regularMarketPrice: baselineFx } }] },
        });
      }
      const match = u.match(/\/v8\/finance\/chart\/([^?]+)/);
      if (match) {
        const sym = decodeURIComponent(match[1]);
        const co = byYahooSymbol.get(sym);
        if (co) {
          return makeJsonResponse({
            chart: { result: [{ meta: { regularMarketPrice: Number(co.price) } }] },
          });
        }
      }
      return new Response('not found', { status: 404 });
    };

    // 1. Unchanged quotes & FX should skip writing js/data.js
    const skippedRes = await updateDataFile({
      dataJsPath: tmpDataPath,
      fetchImpl: unchangedFetch,
      nowFn: () => new Date('2026-12-05T00:00:00.000Z'),
      sleepFn: async () => {},
      logger: { warn: () => {}, log: () => {} },
    });
    assert.equal(skippedRes.changed, false);
    assert.equal(skippedRes.written, false);
    assert.equal(
      hasMarketDataChanged(COMPANIES, MARKET_META, skippedRes),
      false,
      'hasMarketDataChanged should return false when prices & FX match baseline'
    );
    const afterSkippedText = await fs.readFile(tmpDataPath, 'utf8');
    assert.equal(afterSkippedText, baselineText, 'js/data.js must remain byte-identical when unchanged');

    // 2. forceWrite: true should write even when unchanged
    const forcedRes = await updateDataFile({
      dataJsPath: tmpDataPath,
      forceWrite: true,
      fetchImpl: unchangedFetch,
      nowFn: () => new Date('2026-12-05T01:00:00.000Z'),
      sleepFn: async () => {},
      logger: { warn: () => {}, log: () => {} },
    });
    assert.equal(forcedRes.changed, false);
    assert.equal(forcedRes.written, true);
    const afterForcedText = await fs.readFile(tmpDataPath, 'utf8');
    assert.match(afterForcedText, /2026-12-05T01:00:00\.000Z/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
