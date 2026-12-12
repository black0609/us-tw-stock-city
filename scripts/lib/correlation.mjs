/**
 * Historical Daily-Return Pearson Correlation Engine & Atomic js/correlations.js Updater.
 *
 * Pure Node.js ES Module (zero external dependencies).
 * Fetches 6-month daily adjusted closes from Yahoo Finance and computes
 * 90-trading-day Pearson correlation coefficients across all companies and supply/demand links.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_HEADERS,
  formatTaipeiTimestamp,
  getYahooSymbolCandidates,
} from './quote-fetcher.mjs';

const execFileAsync = promisify(execFile);

const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export const DEFAULT_WINDOW_DAYS = 90;
export const DEFAULT_MIN_OVERLAP = 20;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPositiveNumber(n) {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function roundTo(val, decimals = 3) {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function formatDateInTimezone(unixSeconds, timeZone) {
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    if (!map.year || !map.month || !map.day) return null;
    return `${map.year}-${map.month}-${map.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Parse Yahoo Finance v8 chart JSON into an ordered Map<YYYY-MM-DD, closePrice>.
 * Prefers adjusted close (`indicators.adjclose[0].adjclose`) and falls back to `quote[0].close`.
 */
export function parseYahooHistoricalCloses(payload) {
  const result = payload?.chart?.result?.[0];
  if (!result) {
    throw new Error('Missing chart.result[0] in Yahoo historical response');
  }

  const timestamps = result.timestamp;
  const adjCloses = result.indicators?.adjclose?.[0]?.adjclose;
  const rawCloses = result.indicators?.quote?.[0]?.close;
  const timeZone = result.meta?.exchangeTimezoneName || 'UTC';

  if (!Array.isArray(timestamps) || timestamps.length === 0) {
    throw new Error('Missing timestamp array in Yahoo historical response');
  }

  const entries = new Map();
  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = Number(timestamps[i]);
    if (!Number.isFinite(ts) || ts <= 0) continue;

    const adj = Array.isArray(adjCloses) ? Number(adjCloses[i]) : NaN;
    const raw = Array.isArray(rawCloses) ? Number(rawCloses[i]) : NaN;
    const price = isPositiveNumber(adj) ? adj : isPositiveNumber(raw) ? raw : NaN;
    if (!isPositiveNumber(price)) continue;

    const dateKey = formatDateInTimezone(ts, timeZone);
    if (!dateKey) continue;
    entries.set(dateKey, price);
  }

  if (entries.size < 2) {
    throw new Error('Insufficient valid historical close points in Yahoo response');
  }

  const sorted = new Map([...entries.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  return sorted;
}

/**
 * Convert ordered Map<YYYY-MM-DD, closePrice> into Map<YYYY-MM-DD, simpleDailyReturn>.
 */
export function computeDailyReturns(closesByDate) {
  const entries =
    closesByDate instanceof Map
      ? [...closesByDate.entries()]
      : Object.entries(closesByDate || {}).sort((a, b) => a[0].localeCompare(b[0]));

  const returns = new Map();
  let prevClose = null;

  for (const [dateKey, closeVal] of entries) {
    const price = Number(closeVal);
    if (!isPositiveNumber(price)) continue;
    if (prevClose !== null) {
      const ret = (price - prevClose) / prevClose;
      if (Number.isFinite(ret)) {
        returns.set(dateKey, ret);
      }
    }
    prevClose = price;
  }

  return returns;
}

function calendarDaysDiff(dateStrA, dateStrB) {
  const a = Date.parse(`${dateStrA}T00:00:00Z`);
  const b = Date.parse(`${dateStrB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  return Math.round((b - a) / 86400000);
}

/**
 * Align US trading-day returns (day t) with the immediately following TW trading-day returns (day t+1),
 * reflecting real-world timezone transmission (US close -> next TW session within 4 calendar days).
 */
export function buildCrossMarketAlignedPairs(usReturns, twReturns, maxCalendarGapDays = 4) {
  if (!(usReturns instanceof Map) || !(twReturns instanceof Map)) return [];

  const usDates = [...usReturns.keys()].sort((a, b) => a.localeCompare(b));
  const twDates = [...twReturns.keys()].sort((a, b) => a.localeCompare(b));
  const pairs = [];
  const usedUsDates = new Set();

  let usIdx = 0;
  for (const twDate of twDates) {
    while (usIdx + 1 < usDates.length && usDates[usIdx + 1] < twDate) {
      usIdx += 1;
    }
    const candidateUsDate = usDates[usIdx];
    if (!candidateUsDate || candidateUsDate >= twDate) continue;
    if (usedUsDates.has(candidateUsDate)) continue;

    const gap = calendarDaysDiff(candidateUsDate, twDate);
    if (gap >= 1 && gap <= maxCalendarGapDays) {
      usedUsDates.add(candidateUsDate);
      pairs.push([usReturns.get(candidateUsDate), twReturns.get(twDate)]);
    }
  }

  return pairs;
}

/**
 * Compute Pearson correlation coefficient between two daily-return series over the most recent
 * `windowDays` aligned trading dates.
 * For cross-market (US <-> TW) pairs, aligns US close (day t) to the next TW trading day (day t+1).
 */
export function computePearsonCorrelation(
  returnsA,
  returnsB,
  {
    windowDays = DEFAULT_WINDOW_DAYS,
    minOverlap = DEFAULT_MIN_OVERLAP,
    marketA = null,
    marketB = null,
  } = {}
) {
  if (!(returnsA instanceof Map) || !(returnsB instanceof Map)) {
    return null;
  }

  let pairedValues;
  if (marketA === 'US' && marketB === 'TW') {
    pairedValues = buildCrossMarketAlignedPairs(returnsA, returnsB);
  } else if (marketA === 'TW' && marketB === 'US') {
    pairedValues = buildCrossMarketAlignedPairs(returnsB, returnsA).map(([u, t]) => [t, u]);
  } else {
    const overlappingDates = [];
    for (const dateKey of returnsA.keys()) {
      if (returnsB.has(dateKey)) {
        overlappingDates.push(dateKey);
      }
    }
    overlappingDates.sort((a, b) => a.localeCompare(b));
    pairedValues = overlappingDates.map((d) => [returnsA.get(d), returnsB.get(d)]);
  }

  const slicedPairs =
    pairedValues.length > windowDays
      ? pairedValues.slice(pairedValues.length - windowDays)
      : pairedValues;

  const n = slicedPairs.length;
  if (n < minOverlap) {
    return null;
  }

  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of slicedPairs) {
    sumX += x;
    sumY += y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (const [x, y] of slicedPairs) {
    const dx = x - meanX;
    const dy = y - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  const denom = Math.sqrt(varX * varY);
  if (!Number.isFinite(denom) || denom <= 1e-12) {
    return null;
  }

  const r = Math.max(-1, Math.min(1, cov / denom));
  return {
    r: roundTo(r, 3),
    n,
  };
}

async function fetchJsonWithRetry(
  url,
  {
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    timeoutMs = 12000,
    maxRetries = 2,
    baseDelayMs = 300,
  } = {}
) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        headers: DEFAULT_HEADERS,
        signal: controller.signal,
      });
      clearTimeout(timer);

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
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const status = err?.status;
      const retryable = status === undefined || RETRYABLE_HTTP_STATUS.has(status);
      if (retryable && attempt < maxRetries) {
        await sleepFn(baseDelayMs * 2 ** attempt);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError || new Error(`Failed fetching ${url}`);
}

/**
 * Fetch 6-month daily historical closes for a single company from Yahoo Finance.
 */
export async function fetchCompanyHistory(
  company,
  {
    range = '6mo',
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    timeoutMs = 12000,
    maxRetries = 2,
    baseDelayMs = 300,
  } = {}
) {
  const symbols = getYahooSymbolCandidates(company);
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  const errors = [];

  for (const sym of symbols) {
    for (const host of hosts) {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=${encodeURIComponent(range)}`;
      try {
        const payload = await fetchJsonWithRetry(url, {
          fetchImpl,
          sleepFn,
          timeoutMs,
          maxRetries,
          baseDelayMs,
        });
        const closes = parseYahooHistoricalCloses(payload);
        return {
          companyId: company.id,
          ticker: company.ticker,
          symbol: sym,
          closes,
          returns: computeDailyReturns(closes),
          status: 'ok',
          errors,
        };
      } catch (err) {
        errors.push(`yahoo(${sym}@${host}): ${err.message}`);
      }
    }
  }

  return {
    companyId: company.id,
    ticker: company.ticker,
    symbol: symbols[0],
    closes: null,
    returns: null,
    status: 'failed',
    errors,
  };
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function next() {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

/**
 * Fetch historical returns for all companies with polite concurrency.
 */
export async function fetchAllCompanyHistories(
  companies,
  {
    range = '6mo',
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    concurrency = 5,
    timeoutMs = 12000,
    maxRetries = 2,
    baseDelayMs = 300,
  } = {}
) {
  const results = await runWithConcurrency(companies, concurrency, (company) =>
    fetchCompanyHistory(company, {
      range,
      fetchImpl,
      sleepFn,
      timeoutMs,
      maxRetries,
      baseDelayMs,
    })
  );

  const historiesById = new Map();
  for (const item of results) {
    historiesById.set(item.companyId, item);
  }
  return historiesById;
}

/**
 * Build correlation summaries for every supply/demand link and every company.
 */
export function buildCorrelationDataset({
  companies,
  links,
  historiesById,
  windowDays = DEFAULT_WINDOW_DAYS,
  minOverlap = DEFAULT_MIN_OVERLAP,
  topPositiveCount = 5,
  topDivergentCount = 3,
  nowFn = () => new Date(),
}) {
  const now = nowFn();
  const updatedAt = now.toISOString();
  const updatedAtTaipei = formatTaipeiTimestamp(now);

  // Build adjacency set of directly linked company pairs
  const linkedPairs = new Set();
  for (const link of links) {
    linkedPairs.add(`${link.from}::${link.to}`);
    linkedPairs.add(`${link.to}::${link.from}`);
  }

  // Compute full pairwise correlation cache (upper triangle)
  const pairCache = new Map();
  const getPairKey = (a, b) => (a < b ? `${a}::${b}` : `${b}::${a}`);

  for (let i = 0; i < companies.length; i += 1) {
    const compA = companies[i];
    const retA = historiesById.get(compA.id)?.returns;
    if (!retA) continue;

    for (let j = i + 1; j < companies.length; j += 1) {
      const compB = companies[j];
      const retB = historiesById.get(compB.id)?.returns;
      if (!retB) continue;

      const corr = computePearsonCorrelation(retA, retB, {
        windowDays,
        minOverlap,
        marketA: compA.market,
        marketB: compB.market,
      });
      if (corr) {
        pairCache.set(getPairKey(compA.id, compB.id), corr);
      }
    }
  }

  // 1. Link correlations
  const linkCorrelations = {};
  let computedLinks = 0;
  let linkCorrSum = 0;
  let strongPositiveLinks = 0;
  let divergentLinks = 0;

  for (const link of links) {
    const corr = pairCache.get(getPairKey(link.from, link.to)) || null;
    if (corr) {
      linkCorrelations[link.id] = { r: corr.r, n: corr.n };
      computedLinks += 1;
      linkCorrSum += corr.r;
      if (corr.r >= 0.7) strongPositiveLinks += 1;
      if (corr.r < 0.15) divergentLinks += 1;
    }
  }

  // 2. Company correlation profiles
  const companyCorrelations = {};
  let computedCompanies = 0;

  for (const comp of companies) {
    const hist = historiesById.get(comp.id);
    const sampleDays = hist?.returns ? Math.min(hist.returns.size, windowDays) : 0;

    const peers = [];
    for (const other of companies) {
      if (other.id === comp.id) continue;
      const corr = pairCache.get(getPairKey(comp.id, other.id));
      if (!corr) continue;
      peers.push({
        id: other.id,
        r: corr.r,
        n: corr.n,
        isLinked: linkedPairs.has(`${comp.id}::${other.id}`),
      });
    }

    if (peers.length > 0) {
      computedCompanies += 1;
    }

    const sortedDesc = [...peers].sort((a, b) => b.r - a.r || a.id.localeCompare(b.id));
    const topPositive = sortedDesc.slice(0, topPositiveCount);
    const topPositiveIds = new Set(topPositive.map((p) => p.id));

    const sortedAsc = [...peers]
      .filter((p) => !topPositiveIds.has(p.id))
      .sort((a, b) => a.r - b.r || a.id.localeCompare(b.id));
    const topDivergent = sortedAsc.slice(0, topDivergentCount);

    // Average correlation across directly connected supply/demand links
    const connectedLinkRs = [];
    for (const link of links) {
      if (link.from !== comp.id && link.to !== comp.id) continue;
      const lc = linkCorrelations[link.id];
      if (lc && Number.isFinite(lc.r)) {
        connectedLinkRs.push(lc.r);
      }
    }

    const avgLinkCorr =
      connectedLinkRs.length > 0
        ? roundTo(
            connectedLinkRs.reduce((acc, v) => acc + v, 0) / connectedLinkRs.length,
            3
          )
        : null;

    companyCorrelations[comp.id] = {
      avgLinkCorr,
      linkCount: connectedLinkRs.length,
      sampleDays,
      topPositive,
      topDivergent,
    };
  }

  const meta = {
    updatedAt,
    updatedAtTaipei,
    timezone: 'Asia/Taipei',
    windowDays,
    minOverlap,
    method: 'pearson_daily_return',
    crossMarketAlignment: 'us_close_to_next_tw_open',
    source: 'yahoo_chart_1d_6mo',
    summary: {
      totalCompanies: companies.length,
      computedCompanies,
      totalLinks: links.length,
      computedLinks,
      avgLinkCorrelation:
        computedLinks > 0 ? roundTo(linkCorrSum / computedLinks, 3) : null,
      strongPositiveLinks,
      divergentLinks,
    },
  };

  return {
    meta,
    linkCorrelations,
    companyCorrelations,
  };
}

/**
 * Render `js/correlations.js` pure ES module source with helper classifiers.
 */
export function renderCorrelationsModuleSource({
  meta,
  linkCorrelations,
  companyCorrelations,
}) {
  return `/**
 * 美台股 3D 供需鏈金融城市 — 歷史日報酬率 Pearson 相關係數評估資料模組
 * Auto-generated by scripts/update-correlations.mjs (Pure ES Module, zero dependencies)
 */

export const CORRELATION_META = ${JSON.stringify(meta, null, 2)};

export const LINK_CORRELATIONS = ${JSON.stringify(linkCorrelations, null, 2)};

export const COMPANY_CORRELATIONS = ${JSON.stringify(companyCorrelations, null, 2)};

/**
 * 依 Pearson 相關係數 r 值回傳連動評級、樣式類別與供需鏈解讀說明
 * @param {number|null|undefined} r
 */
export function classifyCorrelation(r) {
  const num = Number(r);
  if (r == null || !Number.isFinite(num)) {
    return {
      key: 'unavailable',
      label: '資料不足',
      shortLabel: 'N/A',
      cls: 'corr-badge-neutral',
      barCls: 'neutral',
      linkInsight: '目前歷史交易日重疊樣本不足，暫無法評估股價連動性。',
    };
  }
  if (num >= 0.7) {
    return {
      key: 'strong_positive',
      label: '高度正相關',
      shortLabel: '高度連動',
      cls: 'corr-badge-strong-pos',
      barCls: 'strong-pos',
      linkInsight: '上下游股價高度同向連動，基本面供需與市場定價高度一致。',
    };
  }
  if (num >= 0.4) {
    return {
      key: 'moderate_positive',
      label: '中度正相關',
      shortLabel: '中度連動',
      cls: 'corr-badge-mod-pos',
      barCls: 'mod-pos',
      linkInsight: '上下游股價呈中度正相關，景氣循環具明顯連動性。',
    };
  }
  if (num >= 0.15) {
    return {
      key: 'weak_positive',
      label: '低度正相關',
      shortLabel: '連動偏弱',
      cls: 'corr-badge-weak-pos',
      barCls: 'weak-pos',
      linkInsight: '雖具供需鏈關係，但近期股價連動偏弱，可能受個股題材或跨市場節奏差異影響。',
    };
  }
  if (num > -0.15) {
    return {
      key: 'neutral',
      label: '幾乎無相關',
      shortLabel: '走勢獨立',
      cls: 'corr-badge-neutral',
      barCls: 'neutral',
      linkInsight: '近期股價走勢明顯脫鉤／獨立，可留意是否存在補漲或基本面落差機會。',
    };
  }
  if (num > -0.4) {
    return {
      key: 'weak_negative',
      label: '低度負相關',
      shortLabel: '輕度背離',
      cls: 'corr-badge-weak-neg',
      barCls: 'weak-neg',
      linkInsight: '近期股價略呈反向背離，資金輪動或估值修正方向出現分歧。',
    };
  }
  return {
    key: 'negative',
    label: '顯著負相關',
    shortLabel: '明顯背離',
    cls: 'corr-badge-neg',
    barCls: 'neg',
    linkInsight: '上下游股價呈現明顯反向走勢，具高度背離或資金對沖特徵。',
  };
}

/**
 * 查詢指定供需鏈道路的相關係數評估
 * @param {string} linkId
 */
export function getLinkCorrelation(linkId) {
  const entry = LINK_CORRELATIONS[linkId];
  if (!entry || !Number.isFinite(Number(entry.r))) {
    return null;
  }
  return {
    ...entry,
    ...classifyCorrelation(entry.r),
  };
}

/**
 * 查詢指定企業的相關係數評估（含供需鏈平均相關與最高/背離個股排行）
 * @param {string} companyId
 */
export function getCompanyCorrelation(companyId) {
  const entry = COMPANY_CORRELATIONS[companyId];
  if (!entry) return null;
  return {
    ...entry,
    avgClassification: classifyCorrelation(entry.avgLinkCorr),
  };
}
`;
}

/**
 * Validate generated `js/correlations.js` via `node --check` and dynamic import, then atomically rename.
 */
export async function writeValidatedCorrelationsJs(correlationsJsPath, nextSource) {
  const absPath = path.resolve(correlationsJsPath);
  const dir = path.dirname(absPath);
  const tmpPath = path.join(dir, `.correlations.js.tmp.${process.pid}.${Date.now()}.mjs`);

  await fs.writeFile(tmpPath, nextSource, 'utf8');

  try {
    await execFileAsync(process.execPath, ['--check', tmpPath]);
    const mod = await import(`${pathToFileURL(tmpPath).href}?v=${Date.now()}`);

    if (!mod.CORRELATION_META || typeof mod.CORRELATION_META.updatedAt !== 'string') {
      throw new Error('Validation failed: CORRELATION_META.updatedAt missing');
    }
    if (!mod.LINK_CORRELATIONS || typeof mod.LINK_CORRELATIONS !== 'object') {
      throw new Error('Validation failed: LINK_CORRELATIONS missing');
    }
    if (!mod.COMPANY_CORRELATIONS || typeof mod.COMPANY_CORRELATIONS !== 'object') {
      throw new Error('Validation failed: COMPANY_CORRELATIONS missing');
    }
    if (
      typeof mod.classifyCorrelation !== 'function' ||
      typeof mod.getLinkCorrelation !== 'function' ||
      typeof mod.getCompanyCorrelation !== 'function'
    ) {
      throw new Error('Validation failed: correlation helper exports missing');
    }

    await fs.rename(tmpPath, absPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * End-to-end updater for `js/correlations.js`.
 */
export async function updateCorrelationsFile({
  dataJsPath,
  correlationsJsPath,
  windowDays = DEFAULT_WINDOW_DAYS,
  minOverlap = DEFAULT_MIN_OVERLAP,
  range = '6mo',
  dryRun = false,
  fetchImpl = globalThis.fetch,
  nowFn = () => new Date(),
  sleepFn = defaultSleep,
  concurrency = 5,
  timeoutMs = 12000,
  maxRetries = 2,
  baseDelayMs = 300,
} = {}) {
  const absDataPath = path.resolve(dataJsPath);
  const absCorrPath = path.resolve(correlationsJsPath);
  const dataMod = await import(`${pathToFileURL(absDataPath).href}?t=${Date.now()}`);

  const historiesById = await fetchAllCompanyHistories(dataMod.COMPANIES, {
    range,
    fetchImpl,
    sleepFn,
    concurrency,
    timeoutMs,
    maxRetries,
    baseDelayMs,
  });

  const dataset = buildCorrelationDataset({
    companies: dataMod.COMPANIES,
    links: dataMod.LINKS,
    historiesById,
    windowDays,
    minOverlap,
    nowFn,
  });

  const written = !dryRun;
  if (written) {
    const source = renderCorrelationsModuleSource(dataset);
    await writeValidatedCorrelationsJs(absCorrPath, source);
  }

  const failedTickers = [];
  for (const [, hist] of historiesById.entries()) {
    if (hist.status !== 'ok') {
      failedTickers.push({ ticker: hist.ticker, errors: hist.errors });
    }
  }

  return {
    ...dataset,
    dryRun,
    written,
    correlationsJsPath: absCorrPath,
    failedTickers,
  };
}
