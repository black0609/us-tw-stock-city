/**
 * Live Stock Price & USD/TWD FX Fetcher with Multi-Source Fallback
 * and Atomic js/data.js Updater.
 *
 * Pure Node.js ES Module (zero external dependencies).
 * Supports dependency injection (fetchImpl, nowFn, sleepFn, logger)
 * for deterministic unit and fallback testing.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

export const DEFAULT_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'application/json,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};

const TPEX_OTC_TICKERS = new Set(['6488.TW', '5274.TW', '3324.TW']);
const NYSE_US_TICKERS = new Set([
  'ORCL',
  'TSM',
  'CRM',
  'NOW',
  'VRT',
  'DELL',
  'ETN',
  'NEE',
  'VST',
  'CCJ',
  'COHR',
  'ANET',
  'GEV',
  'SNOW',
]);
const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const TWSE_MIS_HEADERS = {
  ...DEFAULT_HEADERS,
  referer: 'https://mis.twse.com.tw/stock/fibest.jsp',
};

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatTaipeiTimestamp(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second} (Asia/Taipei)`;
}

function isTaiwanCompany(companyOrTicker) {
  if (typeof companyOrTicker === 'string') {
    return /\.TWO?$/i.test(companyOrTicker.trim());
  }
  const ticker = String(companyOrTicker?.ticker || '').trim();
  return companyOrTicker?.market === 'TW' || /\.TWO?$/i.test(ticker);
}

function resolveTwExchange(companyOrTicker, twExchangeOverride = null) {
  const explicit =
    twExchangeOverride ??
    (typeof companyOrTicker === 'object' && companyOrTicker !== null
      ? companyOrTicker.twExchange
      : null);
  const normalized = String(explicit || '').trim().toLowerCase();
  if (normalized === 'otc' || normalized === 'tpex') return 'otc';
  if (normalized === 'tse' || normalized === 'twse') return 'tse';

  const ticker =
    typeof companyOrTicker === 'string'
      ? companyOrTicker
      : String(companyOrTicker?.ticker || '');
  const upper = ticker.trim().toUpperCase();
  if (upper.endsWith('.TWO') || TPEX_OTC_TICKERS.has(upper)) {
    return 'otc';
  }
  return 'tse';
}

export function toYahooSymbol(tickerOrCompany, twExchange = null) {
  const rawTicker =
    typeof tickerOrCompany === 'string'
      ? tickerOrCompany
      : String(tickerOrCompany?.ticker || '');
  const upper = rawTicker.trim().toUpperCase();
  if (!isTaiwanCompany(tickerOrCompany)) {
    return upper;
  }
  const code = upper.replace(/\.TWO?$/, '');
  const exchange = resolveTwExchange(tickerOrCompany, twExchange);
  return exchange === 'otc' ? `${code}.TWO` : `${code}.TW`;
}

export function getYahooSymbolCandidates(companyOrTicker) {
  const rawTicker =
    typeof companyOrTicker === 'string'
      ? companyOrTicker
      : String(companyOrTicker?.ticker || '');
  const upper = rawTicker.trim().toUpperCase();
  if (!isTaiwanCompany(companyOrTicker)) {
    return [upper];
  }
  const code = upper.replace(/\.TWO?$/, '');
  const primary = resolveTwExchange(companyOrTicker) === 'otc' ? `${code}.TWO` : `${code}.TW`;
  const secondary = primary.endsWith('.TWO') ? `${code}.TW` : `${code}.TWO`;
  return [primary, secondary];
}

export function getGoogleFinanceCandidates(company) {
  const ticker = String(company.ticker || '').trim().toUpperCase();
  if (isTaiwanCompany(company)) {
    const code = ticker.replace(/\.TWO?$/, '');
    return [`${code}:TPE`];
  }
  if (NYSE_US_TICKERS.has(ticker)) {
    return [`${ticker}:NYSE`, `${ticker}:NASDAQ`];
  }
  return [`${ticker}:NASDAQ`, `${ticker}:NYSE`];
}

export function toTwseMisChannel(tickerOrCompany, twExchange = null) {
  const rawTicker =
    typeof tickerOrCompany === 'string'
      ? tickerOrCompany
      : String(tickerOrCompany?.ticker || '');
  const upper = rawTicker.trim().toUpperCase();
  const code = upper.replace(/\.TWO?$/, '');
  const prefix = resolveTwExchange(tickerOrCompany, twExchange);
  return `${prefix}_${code}.tw`;
}

export function getTwseMisChannels(companyOrTicker) {
  const rawTicker =
    typeof companyOrTicker === 'string'
      ? companyOrTicker
      : String(companyOrTicker?.ticker || '');
  const code = rawTicker.trim().toUpperCase().replace(/\.TWO?$/, '');
  const primaryPrefix = resolveTwExchange(companyOrTicker);
  const secondaryPrefix = primaryPrefix === 'otc' ? 'tse' : 'otc';
  return [`${primaryPrefix}_${code}.tw`, `${secondaryPrefix}_${code}.tw`];
}

function roundTo(val, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round((Number(val) + Number.EPSILON) * factor) / factor;
}

function isPositiveNumber(n) {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/**
 * Extract balanced JSON array/object literal starting at `startIndex`.
 */
function extractBalancedJson(text, startIndex) {
  const openChar = text[startIndex];
  const closeChar = openChar === '[' ? ']' : openChar === '{' ? '}' : null;
  if (!closeChar) return null;

  let depth = 0;
  let inString = false;
  let quoteChar = '';
  let escaped = false;

  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
      continue;
    }

    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(startIndex, i + 1);
      }
    }
  }
  return null;
}

/**
 * Parse Google Finance `AF_initDataCallback` blocks from HTML.
 * Avoids the top market index strip (`<span jsname="Pdsbrc">`) which returns wrong prices.
 */
export function parseGoogleFinanceCallbacks(html) {
  const callbacks = [];
  const marker = 'AF_initDataCallback(';
  let searchFrom = 0;

  while (true) {
    const idx = html.indexOf(marker, searchFrom);
    if (idx === -1) break;
    searchFrom = idx + marker.length;

    const snippet = html.slice(idx, idx + 400);
    const keyMatch = snippet.match(/key\s*:\s*['"]([^'"]+)['"]/);
    const key = keyMatch ? keyMatch[1] : null;

    const dataKeyIdx = html.indexOf('data:', idx);
    if (dataKeyIdx === -1 || dataKeyIdx - idx > 500) continue;

    let pos = dataKeyIdx + 5;
    while (pos < html.length && /\s/.test(html[pos])) pos += 1;
    if (html[pos] !== '[' && html[pos] !== '{') continue;

    const jsonLiteral = extractBalancedJson(html, pos);
    if (!jsonLiteral) continue;

    try {
      const data = JSON.parse(jsonLiteral);
      callbacks.push({ key, data });
    } catch {
      // Ignore malformed/non-JSON callback payloads
    }
  }

  return callbacks;
}

function extractPriceFromGoogleDataNode(node) {
  if (!Array.isArray(node)) return null;
  const price = Number(node?.[5]?.[0]);
  if (!isPositiveNumber(price)) return null;
  return price;
}

function findGoogleDataNodes(root) {
  const nodes = [];
  if (Array.isArray(root?.[0]?.[0]?.[0])) nodes.push(root[0][0][0]);
  if (Array.isArray(root?.[0]?.[0])) nodes.push(root[0][0]);
  return nodes;
}

const FX_CURRENCY_CODES = new Set([
  'USD', 'TWD', 'EUR', 'JPY', 'GBP', 'CNY', 'CNH', 'HKD', 'KRW', 'SGD', 'AUD', 'CAD', 'CHF',
]);

function normalizeTickerSymbol(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\.TWO?$/, '');
}

function buildExpectedMatchers(expectedSymbols) {
  const cleaned = (Array.isArray(expectedSymbols) ? expectedSymbols : [expectedSymbols])
    .map((s) => String(s || '').trim().toUpperCase())
    .filter(Boolean);

  if (cleaned.length === 0) return [];

  if (
    cleaned.length === 2 &&
    cleaned[0] !== cleaned[1] &&
    FX_CURRENCY_CODES.has(cleaned[0]) &&
    FX_CURRENCY_CODES.has(cleaned[1])
  ) {
    return [{ symbol: cleaned[0], qualifier: cleaned[1] }];
  }

  return cleaned
    .map((entry) => {
      const fxPairMatch = entry.match(/^([A-Z]{3})[-/]([A-Z]{3})$/);
      if (fxPairMatch) {
        return { symbol: fxPairMatch[1], qualifier: fxPairMatch[2] };
      }

      const colonIdx = entry.indexOf(':');
      if (colonIdx !== -1) {
        const symPart = normalizeTickerSymbol(entry.slice(0, colonIdx));
        const exchPart = entry.slice(colonIdx + 1).trim();
        return { symbol: symPart, qualifier: exchPart || null };
      }

      return { symbol: normalizeTickerSymbol(entry), qualifier: null };
    })
    .filter((m) => m.symbol);
}

function nodeMatchesExpectedSymbols(node, matchers) {
  if (matchers.length === 0) return true;
  const tuple = node?.[0];
  if (!Array.isArray(tuple)) return false;

  const nodeSymbol = normalizeTickerSymbol(tuple[0]);
  const nodeQualifier = String(tuple[1] ?? '').trim().toUpperCase();
  if (!nodeSymbol) return false;

  return matchers.some((m) => {
    if (nodeSymbol !== m.symbol) return false;
    if (m.qualifier && nodeQualifier !== m.qualifier) return false;
    return true;
  });
}

/**
 * Extract stock or FX price from Google Finance HTML via `AF_initDataCallback` (`ds:2` or matched callback).
 */
export function parseGoogleFinanceHtml(html, expectedSymbols = []) {
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('Empty Google Finance HTML');
  }

  const callbacks = parseGoogleFinanceCallbacks(html);
  const matchers = buildExpectedMatchers(expectedSymbols);

  // Prefer ds:2 first, matching observed Google Finance SSR layout (arr[0][0][0][5][0])
  const ds2 = callbacks.find((cb) => cb.key === 'ds:2');
  if (ds2) {
    for (const node of findGoogleDataNodes(ds2.data)) {
      const price = extractPriceFromGoogleDataNode(node);
      if (price !== null && nodeMatchesExpectedSymbols(node, matchers)) {
        return price;
      }
    }
  }

  // Fallback scan across other AF_initDataCallback blocks if ds:2 shifts
  for (const cb of callbacks) {
    if (cb.key === 'ds:2') continue;
    for (const node of findGoogleDataNodes(cb.data)) {
      const price = extractPriceFromGoogleDataNode(node);
      if (price === null) continue;
      if (nodeMatchesExpectedSymbols(node, matchers)) {
        return price;
      }
    }
  }

  throw new Error('Could not locate valid quote price in Google Finance AF_initDataCallback');
}

export function parseYahooChartPrice(payload) {
  const meta = payload?.chart?.result?.[0]?.meta;
  if (!meta) {
    throw new Error('Missing chart.result[0].meta in Yahoo response');
  }
  const candidates = [meta.regularMarketPrice, meta.previousClose, meta.chartPreviousClose];
  for (const c of candidates) {
    const num = Number(c);
    if (isPositiveNumber(num)) {
      return num;
    }
  }
  throw new Error('Missing positive regularMarketPrice in Yahoo response');
}

function parseFirstPositiveFromMisLevels(levelStr) {
  if (typeof levelStr !== 'string' || !levelStr.trim()) return null;
  for (const part of levelStr.split('_')) {
    const n = Number(part.trim());
    if (isPositiveNumber(n)) return n;
  }
  return null;
}

function extractMisItemPrice(item) {
  if (!item || typeof item !== 'object') return null;

  // 1. Prefer valid positive numeric z (latest trade price)
  const z = Number(item.z);
  if (isPositiveNumber(z)) return z;

  // 2. Fallback to y (previous official Taiwan market close price — crucial off-hours/weekends)
  const y = Number(item.y);
  if (isPositiveNumber(y)) return y;

  // 3. Fallback to midpoint of valid best bid (b) and best ask (a)
  const bestBid = parseFirstPositiveFromMisLevels(item.b);
  const bestAsk = parseFirstPositiveFromMisLevels(item.a);
  if (isPositiveNumber(bestBid) && isPositiveNumber(bestAsk)) {
    return (bestBid + bestAsk) / 2;
  }

  return null;
}

export function parseTwseMisPrice(payload, expectedCode = null) {
  const list = payload?.msgArray;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('Missing msgArray entries in TWSE MIS response');
  }

  const normalizedExpected = expectedCode
    ? normalizeTickerSymbol(expectedCode)
    : null;

  const item = normalizedExpected
    ? list.find((entry) => normalizeTickerSymbol(entry?.c) === normalizedExpected)
    : list[0];

  if (!item) {
    throw new Error(`Ticker ${normalizedExpected} not found in TWSE MIS msgArray`);
  }

  const price = extractMisItemPrice(item);
  if (isPositiveNumber(price)) {
    return price;
  }

  throw new Error(
    `Invalid z/y/b/a values in TWSE MIS response (c=${item.c}, z=${item.z}, y=${item.y})`
  );
}

async function fetchWithRetry(
  url,
  {
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    timeoutMs = 10000,
    maxRetries = 2,
    baseDelayMs = 300,
    responseType = 'json',
    headers = DEFAULT_HEADERS,
  } = {}
) {
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;

      const res = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal,
      });

      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        err.status = res.status;
        if (RETRYABLE_HTTP_STATUS.has(res.status) && attempt < maxRetries) {
          lastError = err;
          await sleepFn(baseDelayMs * 2 ** attempt);
          continue;
        }
        throw err;
      }

      if (responseType === 'text') {
        return await res.text();
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      const status = err?.status;
      const retryable =
        status === undefined || RETRYABLE_HTTP_STATUS.has(status);
      if (retryable && attempt < maxRetries) {
        await sleepFn(baseDelayMs * 2 ** attempt);
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new Error(`Request failed for ${url}`);
}

/**
 * Fetch live USD/TWD exchange rate with ordered fallbacks:
 * 1. Yahoo Finance TWD=X (query1 -> query2)
 * 2. Google Finance USD-TWD
 * 3. open.er-api.com/v6/latest/USD
 * 4. Retain prior rate
 */
export async function fetchUsdTwdRate({
  priorRate = 32.0,
  fetchImpl = globalThis.fetch,
  sleepFn = defaultSleep,
  timeoutMs = 10000,
  maxRetries = 2,
  baseDelayMs = 300,
} = {}) {
  const errors = [];
  const opts = { fetchImpl, sleepFn, timeoutMs, maxRetries, baseDelayMs };

  // 1. Primary: Yahoo Finance TWD=X (query1 -> query2)
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    const url = `https://${host}/v8/finance/chart/TWD=X?interval=1d&range=1d`;
    try {
      const json = await fetchWithRetry(url, { ...opts, responseType: 'json' });
      const rate = parseYahooChartPrice(json);
      return {
        rate: roundTo(rate, 4),
        source: 'yahoo',
        errors,
      };
    } catch (err) {
      errors.push(`yahoo(${host}): ${err.message}`);
    }
  }

  // 2. Fallback 1: Google Finance USD-TWD
  try {
    const url = 'https://www.google.com/finance/quote/USD-TWD?hl=en';
    const html = await fetchWithRetry(url, { ...opts, responseType: 'text' });
    const rate = parseGoogleFinanceHtml(html, ['USD-TWD']);
    return {
      rate: roundTo(rate, 4),
      source: 'google',
      errors,
    };
  } catch (err) {
    errors.push(`google(USD-TWD): ${err.message}`);
  }

  // 3. Fallback 2: open.er-api.com
  try {
    const url = 'https://open.er-api.com/v6/latest/USD';
    const json = await fetchWithRetry(url, { ...opts, responseType: 'json' });
    const rate = Number(json?.rates?.TWD);
    if (!isPositiveNumber(rate)) {
      throw new Error('Missing positive rates.TWD in open.er-api response');
    }
    return {
      rate: roundTo(rate, 4),
      source: 'er-api',
      errors,
    };
  } catch (err) {
    errors.push(`er-api: ${err.message}`);
  }

  // 4. Final fallback: retain prior rate
  const safePrior = isPositiveNumber(Number(priorRate)) ? Number(priorRate) : 32.0;
  return {
    rate: roundTo(safePrior, 4),
    source: 'retained',
    errors,
  };
}

/**
 * Batch-fetch Taiwan official TWSE / TPEx MIS quotes with polite chunking and pacing.
 * Returns a Map<code, roundedPrice>. Any missing/failed tickers fall back cleanly in fetchCompanyQuote.
 */
export async function fetchTwseMisBatch(
  twCompanies,
  {
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    timeoutMs = 10000,
    maxRetries = 2,
    baseDelayMs = 300,
    chunkSize = 12,
  } = {}
) {
  const pricesByCode = new Map();
  if (!Array.isArray(twCompanies) || twCompanies.length === 0) {
    return pricesByCode;
  }

  const opts = {
    fetchImpl,
    sleepFn,
    timeoutMs,
    maxRetries,
    baseDelayMs,
    responseType: 'json',
    headers: TWSE_MIS_HEADERS,
  };

  for (let i = 0; i < twCompanies.length; i += chunkSize) {
    if (i > 0 && baseDelayMs > 0) {
      await sleepFn(baseDelayMs);
    }

    const chunk = twCompanies.slice(i, i + chunkSize);
    const channels = chunk.map((c) => toTwseMisChannel(c));
    const exCh = channels.map((ch) => encodeURIComponent(ch)).join('|');
    const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${exCh}&json=1`;

    try {
      const json = await fetchWithRetry(url, opts);
      const list = Array.isArray(json?.msgArray) ? json.msgArray : [];
      for (const item of list) {
        const code = normalizeTickerSymbol(item?.c);
        if (!code) continue;
        const price = extractMisItemPrice(item);
        if (isPositiveNumber(price)) {
          pricesByCode.set(code, roundTo(price, 2));
        }
      }
    } catch {
      // Batch request failed; individual fetchCompanyQuote calls will retry per-ticker and fall back cleanly.
    }
  }

  return pricesByCode;
}

/**
 * Fetch a single company's native quote price:
 * - TW stocks: TWSE/TPEx MIS (primary) -> Yahoo Finance (.TW/.TWO) -> Google Finance (TPE) -> retained
 * - US stocks: Yahoo Finance (primary) -> Google Finance (NASDAQ/NYSE) -> retained
 */
export async function fetchCompanyQuote(
  company,
  {
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    timeoutMs = 10000,
    maxRetries = 2,
    baseDelayMs = 300,
    preFetchedTwsePrices = null,
  } = {}
) {
  const errors = [];
  const opts = { fetchImpl, sleepFn, timeoutMs, maxRetries, baseDelayMs };
  const isTw = isTaiwanCompany(company);
  const code = normalizeTickerSymbol(company.ticker);

  // Helper: Yahoo Finance v8/finance/chart (tries candidate symbols across query1 -> query2)
  async function tryYahoo(statusOnSuccess) {
    const yahooCandidates = getYahooSymbolCandidates(company);
    for (const yahooSymbol of yahooCandidates) {
      for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
        const url = `https://${host}/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=1d`;
        try {
          const json = await fetchWithRetry(url, { ...opts, responseType: 'json' });
          const rawPrice = parseYahooChartPrice(json);
          return {
            price: roundTo(rawPrice, 2),
            status: statusOnSuccess,
            source: 'yahoo',
            errors,
          };
        } catch (err) {
          errors.push(`yahoo(${host}/${yahooSymbol}): ${err.message}`);
          if (err?.status === 404) {
            break;
          }
        }
      }
    }
    return null;
  }

  // Helper: Google Finance AF_initDataCallback (ds:2 / scanned)
  async function tryGoogle() {
    const googleCandidates = getGoogleFinanceCandidates(company);
    for (const gfSym of googleCandidates) {
      const url = `https://www.google.com/finance/quote/${gfSym}?hl=en`;
      try {
        const html = await fetchWithRetry(url, { ...opts, responseType: 'text' });
        const rawPrice = parseGoogleFinanceHtml(html, [code, company.id]);
        return {
          price: roundTo(rawPrice, 2),
          status: 'fallback_google',
          source: 'google',
          errors,
        };
      } catch (err) {
        errors.push(`google(${gfSym}): ${err.message}`);
      }
    }
    return null;
  }

  if (isTw) {
    // 1. Primary (TW): Official TWSE / TPEx MIS API
    const preFetched = preFetchedTwsePrices?.get(code);
    if (isPositiveNumber(preFetched)) {
      return {
        price: roundTo(preFetched, 2),
        status: 'updated',
        source: 'twse_mis',
        errors,
      };
    }

    const misChannels = getTwseMisChannels(company);
    for (const channel of misChannels) {
      const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(channel)}&json=1`;
      try {
        const json = await fetchWithRetry(url, {
          ...opts,
          responseType: 'json',
          headers: TWSE_MIS_HEADERS,
        });
        const rawPrice = parseTwseMisPrice(json, code);
        return {
          price: roundTo(rawPrice, 2),
          status: 'updated',
          source: 'twse_mis',
          errors,
        };
      } catch (err) {
        errors.push(`twse_mis(${channel}): ${err.message}`);
      }
    }

    // 2. Fallback 1 (TW): Yahoo Finance (.TW / .TWO)
    const yahooQuote = await tryYahoo('fallback_yahoo');
    if (yahooQuote) return yahooQuote;

    // 3. Fallback 2 (TW): Google Finance (<code>:TPE)
    const googleQuote = await tryGoogle();
    if (googleQuote) return googleQuote;
  } else {
    // 1. Primary (US): Yahoo Finance v8/finance/chart
    const yahooQuote = await tryYahoo('updated');
    if (yahooQuote) return yahooQuote;

    // 2. Fallback 1 (US): Google Finance (NASDAQ / NYSE)
    const googleQuote = await tryGoogle();
    if (googleQuote) return googleQuote;
  }

  // Final fallback: retain last known price
  return {
    price: roundTo(Number(company.price), 2),
    status: 'retained_last_known',
    source: 'retained',
    errors,
  };
}

/**
 * Run async worker pool with bounded concurrency.
 */
async function mapWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await workerFn(items[current], current);
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export function inferPriorUsdTwdRate(companies, marketMeta) {
  if (isPositiveNumber(Number(marketMeta?.usdTwdRate))) {
    return Number(marketMeta.usdTwdRate);
  }
  const tw = (companies || []).filter(
    (c) => c.market === 'TW' && isPositiveNumber(Number(c.price)) && isPositiveNumber(Number(c.priceUSD))
  );
  if (tw.length > 0) {
    const ratios = tw.map((c) => Number(c.price) / Number(c.priceUSD)).sort((a, b) => a - b);
    return roundTo(ratios[Math.floor(ratios.length / 2)], 4);
  }
  return 32.0;
}

/**
 * Fetch live FX rate and all company quotes, returning updated prices & MARKET_META.
 */
export async function fetchAllMarketQuotes({
  companies,
  priorMarketMeta = null,
  fetchImpl = globalThis.fetch,
  nowFn = () => new Date(),
  sleepFn = defaultSleep,
  concurrency = 5,
  timeoutMs = 10000,
  maxRetries = 2,
  baseDelayMs = 300,
  logger = console,
} = {}) {
  const nowDate = nowFn();
  const updatedAt = (nowDate instanceof Date ? nowDate : new Date(nowDate)).toISOString();
  const updatedAtTaipei = formatTaipeiTimestamp(updatedAt);
  const priorRate = inferPriorUsdTwdRate(companies, priorMarketMeta);

  const fxResult = await fetchUsdTwdRate({
    priorRate,
    fetchImpl,
    sleepFn,
    timeoutMs,
    maxRetries,
    baseDelayMs,
  });

  if (fxResult.source === 'retained') {
    logger?.warn?.(
      `[quote-fetcher] FX fallback exhausted; retained USD/TWD=${fxResult.rate}. Errors: ${fxResult.errors.join(' | ')}`
    );
  }

  const twCompanies = (companies || []).filter((c) => isTaiwanCompany(c));
  const twseBatchPrices = await fetchTwseMisBatch(twCompanies, {
    fetchImpl,
    sleepFn,
    timeoutMs,
    maxRetries,
    baseDelayMs,
  });

  const quoteResults = await mapWithConcurrency(companies, concurrency, async (company) => {
    const q = await fetchCompanyQuote(company, {
      fetchImpl,
      sleepFn,
      timeoutMs,
      maxRetries,
      baseDelayMs,
      preFetchedTwsePrices: twseBatchPrices,
    });

    const isRetained = q.status === 'retained_last_known';
    const price = isRetained ? Number(company.price) : q.price;
    const priceUSD = isRetained
      ? Number(company.priceUSD)
      : company.market === 'TW'
        ? roundTo(price / fxResult.rate, 2)
        : price;

    return {
      companyId: company.id,
      ticker: company.ticker,
      market: company.market,
      price,
      priceUSD,
      status: q.status,
      source: q.source,
      errors: q.errors,
    };
  });

  const tickersMeta = {};
  let updatedCount = 0;
  let primaryCount = 0;
  let fallbackCount = 0;
  let retainedCount = 0;

  for (const item of quoteResults) {
    if (item.status === 'retained_last_known') {
      retainedCount += 1;
    } else {
      updatedCount += 1;
      if (item.status === 'updated') primaryCount += 1;
      else fallbackCount += 1;
    }

    tickersMeta[item.ticker] = {
      status: item.status,
      source: item.source,
      updatedAt,
      price: item.price,
      priceUSD: item.priceUSD,
      ...(item.errors.length > 0 ? { errors: item.errors } : {}),
    };
  }

  const marketMeta = {
    updatedAt,
    updatedAtTaipei,
    timezone: 'Asia/Taipei',
    usdTwdRate: fxResult.rate,
    fxSource: fxResult.source,
    ...(fxResult.errors.length > 0 ? { fxErrors: fxResult.errors } : {}),
    summary: {
      total: companies.length,
      updated: updatedCount,
      primary: primaryCount,
      fallback: fallbackCount,
      retained: retainedCount,
    },
    tickers: tickersMeta,
  };

  return {
    marketMeta,
    quotesById: Object.fromEntries(quoteResults.map((r) => [r.companyId, r])),
  };
}

/**
 * Surgically update `MARKET_META`, `price`, and `priceUSD` inside `js/data.js` source text,
 * preserving all comments, `VALUATION_COLORS`, `LINKS`, `SCENARIOS`, and non-price fields.
 */
export function buildUpdatedDataJsSource(originalSource, { marketMeta, quotesById }) {
  let updated = originalSource;

  const metaBlock = `export const MARKET_META = ${JSON.stringify(marketMeta, null, 2)};`;
  const existingMetaRegex = /export const MARKET_META\s*=\s*[\s\S]*?\n\};\n*/;

  if (existingMetaRegex.test(updated)) {
    updated = updated.replace(existingMetaRegex, `${metaBlock}\n\n`);
  } else {
    const companiesAnchor = updated.indexOf('export const COMPANIES = [');
    if (companiesAnchor === -1) {
      throw new Error('Could not find `export const COMPANIES = [` in js/data.js');
    }
    // Insert right before the comment block above COMPANIES, or directly before COMPANIES
    const commentStart = updated.lastIndexOf('/**', companiesAnchor);
    const insertAt =
      commentStart !== -1 && companiesAnchor - commentStart < 400
        ? commentStart
        : companiesAnchor;
    updated = `${updated.slice(0, insertAt)}${metaBlock}\n\n${updated.slice(insertAt)}`;
  }

  const companiesStart = updated.indexOf('export const COMPANIES = [');
  const linksStart = updated.indexOf('export const LINKS = [');
  if (companiesStart === -1 || linksStart === -1 || linksStart <= companiesStart) {
    throw new Error('Could not locate COMPANIES..LINKS bounds in js/data.js');
  }

  let companiesSection = updated.slice(companiesStart, linksStart);

  for (const [companyId, quote] of Object.entries(quotesById)) {
    const escapedId = companyId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockRegex = new RegExp(
      `(\\{\\s*\\r?\\n\\s*id:\\s*['"]${escapedId}['"],[\\s\\S]*?\\r?\\n\\s*price:\\s*)([-+]?\\d+(?:\\.\\d+)?)(\\s*,\\s*\\r?\\n\\s*priceUSD:\\s*)([-+]?\\d+(?:\\.\\d+)?)`,
      'm'
    );

    if (!blockRegex.test(companiesSection)) {
      throw new Error(`Could not locate price/priceUSD block for company id "${companyId}"`);
    }

    companiesSection = companiesSection.replace(
      blockRegex,
      `$1${quote.price}$3${quote.priceUSD}`
    );
  }

  return `${updated.slice(0, companiesStart)}${companiesSection}${updated.slice(linksStart)}`;
}

const DERIVED_PRICE_KEYS = new Set([
  'price',
  'priceUSD',
  'fairPrice',
  'targetPrice',
  'targetPriceUSD',
  'upsidePct',
  'cheapBuyPrice',
  'cheapBuyPriceUSD',
  'pullbackPct',
]);

function stripPriceKeys(company) {
  const out = {};
  for (const k of Object.keys(company).sort()) {
    if (DERIVED_PRICE_KEYS.has(k)) continue;
    out[k] = company[k];
  }
  return out;
}

/**
 * Validate new `js/data.js` syntax (`node --check`) and semantic integrity before atomic rename.
 */
export async function writeValidatedDataJs(dataJsPath, nextSource, baselineModule) {
  const absPath = path.resolve(dataJsPath);
  const dir = path.dirname(absPath);
  const tmpPath = path.join(dir, `.data.js.tmp.${process.pid}.${Date.now()}.mjs`);

  await fs.writeFile(tmpPath, nextSource, 'utf8');

  try {
    // 1. Syntax check
    await execFileAsync(process.execPath, ['--check', tmpPath]);

    // 2. Dynamic ESM import + structural & invariance assertions
    const mod = await import(`${pathToFileURL(tmpPath).href}?v=${Date.now()}`);

    if (!mod.MARKET_META || typeof mod.MARKET_META.updatedAt !== 'string') {
      throw new Error('Validation failed: MARKET_META.updatedAt missing');
    }
    if (!isPositiveNumber(Number(mod.MARKET_META.usdTwdRate))) {
      throw new Error('Validation failed: MARKET_META.usdTwdRate must be > 0');
    }
    if (!Array.isArray(mod.COMPANIES) || mod.COMPANIES.length !== baselineModule.COMPANIES.length) {
      throw new Error(`Validation failed: expected ${baselineModule.COMPANIES.length} companies`);
    }
    if (typeof mod.computeValuationPrices !== 'function') {
      throw new Error('Validation failed: computeValuationPrices export missing');
    }

    for (let i = 0; i < mod.COMPANIES.length; i += 1) {
      const nextCo = mod.COMPANIES[i];
      const baseCo = baselineModule.COMPANIES[i];

      if (!isPositiveNumber(Number(nextCo.price)) || !isPositiveNumber(Number(nextCo.priceUSD))) {
        throw new Error(`Validation failed: non-positive price for ${nextCo.ticker}`);
      }
      if (!isPositiveNumber(Number(nextCo.fairPrice))) {
        throw new Error(`Validation failed: missing or non-positive fairPrice for ${nextCo.ticker}`);
      }
      if (JSON.stringify(stripPriceKeys(nextCo)) !== JSON.stringify(stripPriceKeys(baseCo))) {
        throw new Error(`Validation failed: non-price fields mutated for ${nextCo.ticker}`);
      }
      if (nextCo.market === 'US' && Math.abs(nextCo.price - nextCo.priceUSD) > 1e-6) {
        throw new Error(`Validation failed: US stock ${nextCo.ticker} price !== priceUSD`);
      }
      if (nextCo.market === 'TW') {
        const expectedUsd = nextCo.price / mod.MARKET_META.usdTwdRate;
        const pctDiff = Math.abs(nextCo.priceUSD - expectedUsd) / expectedUsd;
        if (pctDiff > 0.01 && mod.MARKET_META.tickers?.[nextCo.ticker]?.status !== 'retained_last_known') {
          throw new Error(
            `Validation failed: TW stock ${nextCo.ticker} priceUSD=${nextCo.priceUSD} differs >1% from ${expectedUsd}`
          );
        }
      }
    }

    if (JSON.stringify(mod.LINKS) !== JSON.stringify(baselineModule.LINKS)) {
      throw new Error('Validation failed: LINKS mutated');
    }
    if (JSON.stringify(mod.SCENARIOS) !== JSON.stringify(baselineModule.SCENARIOS)) {
      throw new Error('Validation failed: SCENARIOS mutated');
    }
    if (JSON.stringify(mod.VALUATION_COLORS) !== JSON.stringify(baselineModule.VALUATION_COLORS)) {
      throw new Error('Validation failed: VALUATION_COLORS mutated');
    }

    // 3. Atomic rename over target
    await fs.rename(tmpPath, absPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Check whether fetched quotes or USD/TWD FX rate differ from the baseline dataset.
 * Prevents timestamp-only churn in `js/data.js` when markets are closed or quotes are unchanged.
 */
export function hasMarketDataChanged(baselineCompanies, priorMarketMeta, nextResult) {
  if (!priorMarketMeta || !isPositiveNumber(Number(priorMarketMeta.usdTwdRate))) {
    return true;
  }

  const nextFx = Number(nextResult?.marketMeta?.usdTwdRate);
  const prevFx = Number(priorMarketMeta.usdTwdRate);
  if (!isPositiveNumber(nextFx) || Math.abs(nextFx - prevFx) > 1e-6) {
    return true;
  }

  const quotesById = nextResult?.quotesById || {};
  for (const company of baselineCompanies || []) {
    const nextQuote = quotesById[company.id];
    if (!nextQuote) continue;
    if (
      Math.abs(Number(nextQuote.price) - Number(company.price)) > 1e-6 ||
      Math.abs(Number(nextQuote.priceUSD) - Number(company.priceUSD)) > 1e-6
    ) {
      return true;
    }
  }

  return false;
}

/**
 * End-to-end updater function usable both by CLI (`scripts/update-prices.mjs`) and tests.
 */
export async function updateDataFile({
  dataJsPath,
  dryRun = false,
  forceWrite = false,
  fetchImpl = globalThis.fetch,
  nowFn = () => new Date(),
  sleepFn = defaultSleep,
  concurrency = 5,
  timeoutMs = 10000,
  maxRetries = 2,
  baseDelayMs = 300,
  logger = console,
} = {}) {
  const absPath = path.resolve(dataJsPath);
  const originalSource = await fs.readFile(absPath, 'utf8');
  const baselineModule = await import(`${pathToFileURL(absPath).href}?t=${Date.now()}`);

  const result = await fetchAllMarketQuotes({
    companies: baselineModule.COMPANIES,
    priorMarketMeta: baselineModule.MARKET_META || null,
    fetchImpl,
    nowFn,
    sleepFn,
    concurrency,
    timeoutMs,
    maxRetries,
    baseDelayMs,
    logger,
  });

  const changed = hasMarketDataChanged(
    baselineModule.COMPANIES,
    baselineModule.MARKET_META || null,
    result
  );
  const shouldWrite = !dryRun && (forceWrite || changed);

  if (shouldWrite) {
    const nextSource = buildUpdatedDataJsSource(originalSource, result);
    await writeValidatedDataJs(absPath, nextSource, baselineModule);
  }

  return {
    ...result,
    dryRun,
    changed,
    written: shouldWrite,
    dataJsPath: absPath,
  };
}
