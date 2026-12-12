/**
 * Quarterly Balance-Sheet Leverage Ratio (Debt-to-Equity & Debt-to-Assets) Fetcher
 * and Atomic js/leverage.js Updater.
 *
 * Pure Node.js ES Module (zero external dependencies).
 * Fetches quarterly/annual balance-sheet series from Yahoo Finance fundamentals-timeseries.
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

const FUNDAMENTAL_TYPES = [
  'quarterlyTotalDebt',
  'quarterlyStockholdersEquity',
  'quarterlyCommonStockEquity',
  'quarterlyTotalAssets',
  'quarterlyTotalLiabilitiesNetMinorityInterest',
  'annualTotalDebt',
  'annualStockholdersEquity',
  'annualCommonStockEquity',
  'annualTotalAssets',
  'annualTotalLiabilitiesNetMinorityInterest',
];

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function roundTo(val, decimals = 1) {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

function extractLatestReportedValue(timeseriesMap, preferredTypes) {
  for (const typeName of preferredTypes) {
    const arr = timeseriesMap.get(typeName);
    if (!Array.isArray(arr) || arr.length === 0) continue;
    const valid = arr
      .filter((item) => item && item.reportedValue && isFiniteNumber(Number(item.reportedValue.raw)))
      .sort((a, b) => String(a.asOfDate || '').localeCompare(String(b.asOfDate || '')));
    if (valid.length > 0) {
      const latest = valid[valid.length - 1];
      return {
        value: Number(latest.reportedValue.raw),
        asOfDate: latest.asOfDate || null,
        periodType: typeName.startsWith('quarterly') ? 'quarterly' : 'annual',
      };
    }
  }
  return null;
}

/**
 * Parse Yahoo Finance fundamentals-timeseries payload into balance-sheet leverage metrics.
 */
export function parseYahooBalanceSheetMetrics(payload) {
  const results = payload?.timeseries?.result;
  if (!Array.isArray(results) || results.length === 0) {
    throw new Error('Missing timeseries.result in Yahoo fundamentals response');
  }

  const seriesMap = new Map();
  for (const item of results) {
    const typeName = item?.meta?.type?.[0];
    if (!typeName) continue;
    const arr = item[typeName];
    if (Array.isArray(arr)) {
      seriesMap.set(typeName, arr);
    }
  }

  const debtEntry = extractLatestReportedValue(seriesMap, [
    'quarterlyTotalDebt',
    'annualTotalDebt',
  ]);
  const equityEntry = extractLatestReportedValue(seriesMap, [
    'quarterlyStockholdersEquity',
    'quarterlyCommonStockEquity',
    'annualStockholdersEquity',
    'annualCommonStockEquity',
  ]);
  const assetsEntry = extractLatestReportedValue(seriesMap, [
    'quarterlyTotalAssets',
    'annualTotalAssets',
  ]);
  const liabEntry = extractLatestReportedValue(seriesMap, [
    'quarterlyTotalLiabilitiesNetMinorityInterest',
    'annualTotalLiabilitiesNetMinorityInterest',
  ]);

  if (!assetsEntry && !equityEntry && !debtEntry) {
    throw new Error('No balance-sheet leverage fields found in Yahoo fundamentals response');
  }

  const totalDebt = debtEntry ? Math.max(0, debtEntry.value) : 0;
  const totalEquity = equityEntry ? equityEntry.value : null;
  const totalAssets = assetsEntry && assetsEntry.value > 0 ? assetsEntry.value : null;
  const totalLiabilities =
    liabEntry && liabEntry.value >= 0
      ? liabEntry.value
      : totalAssets != null && totalEquity != null
        ? Math.max(0, totalAssets - totalEquity)
        : null;

  const negativeEquity = totalEquity != null && totalEquity <= 0;

  const debtToEquityPct =
    totalEquity != null && totalEquity > 0
      ? roundTo((totalDebt / totalEquity) * 100, 1)
      : null;

  const debtRatioPct =
    totalLiabilities != null && totalAssets != null && totalAssets > 0
      ? roundTo((totalLiabilities / totalAssets) * 100, 1)
      : null;

  const financingDebtRatioPct =
    totalAssets != null && totalAssets > 0
      ? roundTo((totalDebt / totalAssets) * 100, 1)
      : null;

  const dates = [
    debtEntry?.asOfDate,
    equityEntry?.asOfDate,
    assetsEntry?.asOfDate,
    liabEntry?.asOfDate,
  ]
    .filter(Boolean)
    .sort();

  const asOfDate = dates.length > 0 ? dates[dates.length - 1] : null;
  const periodType =
    debtEntry?.periodType ||
    equityEntry?.periodType ||
    assetsEntry?.periodType ||
    'quarterly';

  return {
    asOfDate,
    periodType,
    debtToEquityPct,
    debtRatioPct,
    financingDebtRatioPct,
    negativeEquity,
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
 * Fetch latest quarterly/annual balance-sheet leverage ratios for one company.
 */
export async function fetchCompanyLeverage(
  company,
  {
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    nowFn = () => new Date(),
    timeoutMs = 12000,
    maxRetries = 2,
    baseDelayMs = 300,
  } = {}
) {
  const symbols = getYahooSymbolCandidates(company);
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  const errors = [];

  const period2 = Math.floor(nowFn().getTime() / 1000);
  const period1 = period2 - 86400 * 600;
  const typesParam = FUNDAMENTAL_TYPES.join(',');

  for (const sym of symbols) {
    for (const host of hosts) {
      const url = `https://${host}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(sym)}?type=${typesParam}&period1=${period1}&period2=${period2}`;
      try {
        const payload = await fetchJsonWithRetry(url, {
          fetchImpl,
          sleepFn,
          timeoutMs,
          maxRetries,
          baseDelayMs,
        });
        const metrics = parseYahooBalanceSheetMetrics(payload);
        return {
          companyId: company.id,
          ticker: company.ticker,
          symbol: sym,
          status: 'ok',
          metrics,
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
    status: 'failed',
    metrics: null,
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

export async function fetchAllCompanyLeverage(
  companies,
  {
    fetchImpl = globalThis.fetch,
    sleepFn = defaultSleep,
    nowFn = () => new Date(),
    concurrency = 5,
    timeoutMs = 12000,
    maxRetries = 2,
    baseDelayMs = 300,
  } = {}
) {
  const results = await runWithConcurrency(companies, concurrency, (company) =>
    fetchCompanyLeverage(company, {
      fetchImpl,
      sleepFn,
      nowFn,
      timeoutMs,
      maxRetries,
      baseDelayMs,
    })
  );

  const leverageById = new Map();
  for (const item of results) {
    leverageById.set(item.companyId, item);
  }
  return leverageById;
}

export function buildLeverageDataset({
  companies,
  leverageById,
  nowFn = () => new Date(),
}) {
  const now = nowFn();
  const updatedAt = now.toISOString();
  const updatedAtTaipei = formatTaipeiTimestamp(now);

  const companyLeverage = {};
  let computedCompanies = 0;
  let deSum = 0;
  let deCount = 0;
  let drSum = 0;
  let drCount = 0;
  let highRiskCount = 0;
  let lowRiskCount = 0;

  for (const comp of companies) {
    const item = leverageById.get(comp.id);
    if (!item || item.status !== 'ok' || !item.metrics) continue;

    const m = item.metrics;
    companyLeverage[comp.id] = {
      debtToEquityPct: m.debtToEquityPct,
      debtRatioPct: m.debtRatioPct,
      financingDebtRatioPct: m.financingDebtRatioPct,
      negativeEquity: Boolean(m.negativeEquity),
      asOfDate: m.asOfDate,
      periodType: m.periodType,
    };
    computedCompanies += 1;

    if (isFiniteNumber(m.debtToEquityPct)) {
      deSum += m.debtToEquityPct;
      deCount += 1;
    }
    if (isFiniteNumber(m.debtRatioPct)) {
      drSum += m.debtRatioPct;
      drCount += 1;
    }
    if (m.negativeEquity || (isFiniteNumber(m.debtToEquityPct) && m.debtToEquityPct >= 150) || (isFiniteNumber(m.debtRatioPct) && m.debtRatioPct >= 75)) {
      highRiskCount += 1;
    } else if (
      isFiniteNumber(m.debtToEquityPct) &&
      m.debtToEquityPct < 30 &&
      (!isFiniteNumber(m.debtRatioPct) || m.debtRatioPct < 35)
    ) {
      lowRiskCount += 1;
    }
  }

  const meta = {
    updatedAt,
    updatedAtTaipei,
    timezone: 'Asia/Taipei',
    source: 'yahoo_fundamentals_timeseries',
    summary: {
      totalCompanies: companies.length,
      computedCompanies,
      avgDebtToEquityPct: deCount > 0 ? roundTo(deSum / deCount, 1) : null,
      avgDebtRatioPct: drCount > 0 ? roundTo(drSum / drCount, 1) : null,
      highRiskCount,
      lowRiskCount,
    },
  };

  return {
    meta,
    companyLeverage,
  };
}

export function renderLeverageModuleSource({ meta, companyLeverage }) {
  return `/**
 * 美台股 3D 供需鏈金融城市 — 企業融資負債比率（D/E & 總負債比率）資料模組
 * Auto-generated by scripts/update-leverage.mjs (Pure ES Module, zero dependencies)
 */

export const LEVERAGE_META = ${JSON.stringify(meta, null, 2)};

export const COMPANY_LEVERAGE = ${JSON.stringify(companyLeverage, null, 2)};

/**
 * 依負債權益比 (D/E) 與總負債比率評估財務槓桿風險等級
 * @param {{ debtToEquityPct?: number|null, debtRatioPct?: number|null, negativeEquity?: boolean }|null} entry
 */
export function classifyLeverage(entry) {
  if (!entry) {
    return {
      key: 'unavailable',
      label: '資料不足',
      cls: 'lev-badge-neutral',
      textCls: 'lev-text-neutral',
      note: '暫無最新季報資產負債表資料。',
    };
  }

  const de = entry.debtToEquityPct != null ? Number(entry.debtToEquityPct) : null;
  const dr = entry.debtRatioPct != null ? Number(entry.debtRatioPct) : null;
  const validDe = de != null && Number.isFinite(de);
  const validDr = dr != null && Number.isFinite(dr);

  if (entry.negativeEquity) {
    return {
      key: 'high',
      label: '負淨值高槓桿',
      cls: 'lev-badge-high',
      textCls: 'lev-text-high',
      note: '股東權益為負值（多見於大規模庫藏股或累積虧損），財務槓桿風險偏高。',
    };
  }
  if (!validDe && !validDr) {
    return {
      key: 'unavailable',
      label: '資料不足',
      cls: 'lev-badge-neutral',
      textCls: 'lev-text-neutral',
      note: '暫無最新季報資產負債表資料。',
    };
  }
  if ((validDe && de >= 150) || (validDr && dr >= 75)) {
    return {
      key: 'high',
      label: '高槓桿風險',
      cls: 'lev-badge-high',
      textCls: 'lev-text-high',
      note: '舉債比重偏高，升息或景氣反轉時需留意利息與償債壓力。',
    };
  }
  if ((validDe && de >= 70) || (validDr && dr >= 55)) {
    return {
      key: 'moderate',
      label: '中度槓桿',
      cls: 'lev-badge-moderate',
      textCls: 'lev-text-moderate',
      note: '舉債與資本結構處於溫和可控區間。',
    };
  }
  if ((validDe && de >= 30) || (validDr && dr >= 35)) {
    return {
      key: 'healthy',
      label: '穩健槓桿',
      cls: 'lev-badge-healthy',
      textCls: 'lev-text-healthy',
      note: '資本結構穩健，負債水位控制良好。',
    };
  }
  return {
    key: 'low',
    label: '低負債穩健',
    cls: 'lev-badge-low',
    textCls: 'lev-text-low',
    note: '財務體質極為穩健，幾乎無有息負債壓力。',
  };
}

/**
 * 查詢指定企業的融資負債比率與風險評級
 * @param {string} companyId
 */
export function getCompanyLeverage(companyId) {
  const entry = COMPANY_LEVERAGE[companyId];
  if (!entry) return null;
  return {
    ...entry,
    risk: classifyLeverage(entry),
  };
}
`;
}

export async function writeValidatedLeverageJs(leverageJsPath, nextSource) {
  const absPath = path.resolve(leverageJsPath);
  const dir = path.dirname(absPath);
  const tmpPath = path.join(dir, `.leverage.js.tmp.${process.pid}.${Date.now()}.mjs`);

  await fs.writeFile(tmpPath, nextSource, 'utf8');

  try {
    await execFileAsync(process.execPath, ['--check', tmpPath]);
    const mod = await import(`${pathToFileURL(tmpPath).href}?v=${Date.now()}`);

    if (!mod.LEVERAGE_META || typeof mod.LEVERAGE_META.updatedAt !== 'string') {
      throw new Error('Validation failed: LEVERAGE_META.updatedAt missing');
    }
    if (!mod.COMPANY_LEVERAGE || typeof mod.COMPANY_LEVERAGE !== 'object') {
      throw new Error('Validation failed: COMPANY_LEVERAGE missing');
    }
    if (
      typeof mod.classifyLeverage !== 'function' ||
      typeof mod.getCompanyLeverage !== 'function'
    ) {
      throw new Error('Validation failed: leverage helper exports missing');
    }

    await fs.rename(tmpPath, absPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function updateLeverageFile({
  dataJsPath,
  leverageJsPath,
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
  const absLevPath = path.resolve(leverageJsPath);
  const dataMod = await import(`${pathToFileURL(absDataPath).href}?t=${Date.now()}`);

  const leverageById = await fetchAllCompanyLeverage(dataMod.COMPANIES, {
    fetchImpl,
    sleepFn,
    nowFn,
    concurrency,
    timeoutMs,
    maxRetries,
    baseDelayMs,
  });

  const dataset = buildLeverageDataset({
    companies: dataMod.COMPANIES,
    leverageById,
    nowFn,
  });

  const written = !dryRun;
  if (written) {
    const source = renderLeverageModuleSource(dataset);
    await writeValidatedLeverageJs(absLevPath, source);
  }

  const failedTickers = [];
  for (const [, item] of leverageById.entries()) {
    if (item.status !== 'ok') {
      failedTickers.push({ ticker: item.ticker, errors: item.errors });
    }
  }

  return {
    ...dataset,
    dryRun,
    written,
    leverageJsPath: absLevPath,
    failedTickers,
  };
}
