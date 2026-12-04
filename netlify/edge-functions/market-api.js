import {
  COMPANIES,
  MARKET_META,
  SCENARIOS,
  computeValuationPrices,
  getLinksForScenario,
} from "../../js/data.js";

function withValuationPrices(company) {
  return {
    ...company,
    ...computeValuationPrices(company),
  };
}

/**
 * Netlify Edge Function: JSON API for US & TW Stock Supply/Demand City
 * Endpoint: GET /api/market
 *
 * Supported query parameters:
 *   - market:   "ALL" | "US" | "TW" (default: "ALL")
 *   - buyOnly:  "true" | "false"    (filter to blue-flag undervalued buy picks)
 *   - scenario: "normal" | "ai_boom" | "slowdown" (default: "normal")
 *   - ticker:   e.g. "NVDA" or "2330.TW" (or "2330") to inspect a single company
 */
export default async (request, context) => {
  const url = new URL(request.url);
  const marketParam = (url.searchParams.get("market") || "ALL").toUpperCase();
  const buyOnly = url.searchParams.get("buyOnly") === "true";
  const scenarioParam = url.searchParams.get("scenario") || "normal";
  const tickerParam = (url.searchParams.get("ticker") || "").trim().toUpperCase();

  const scenarioKey = Object.prototype.hasOwnProperty.call(SCENARIOS, scenarioParam)
    ? scenarioParam
    : "normal";
  const scenarioMeta = SCENARIOS[scenarioKey];
  const allLinks = getLinksForScenario(scenarioKey);

  const headers = {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    // Paired with config.cache = "manual" for 1-hour edge caching
    "cache-control": "public, max-age=60, s-maxage=3600, stale-while-revalidate=60",
    "netlify-cdn-cache-control": "public, s-maxage=3600, stale-while-revalidate=60",
    "netlify-vary": "query=market|buyOnly|scenario|ticker",
  };

  // Single-company lookup mode
  if (tickerParam) {
    const company = COMPANIES.find(
      (c) =>
        c.id.toUpperCase() === tickerParam ||
        c.ticker.toUpperCase() === tickerParam ||
        c.ticker.toUpperCase().replace(".TW", "") === tickerParam
    );

    if (!company) {
      return new Response(
        JSON.stringify({
          error: "Company not found",
          ticker: tickerParam,
          availableTickers: COMPANIES.map((c) => c.ticker),
        }),
        { status: 404, headers }
      );
    }

    const connectedLinks = allLinks.filter(
      (l) => l.from === company.id || l.to === company.id
    );

    return new Response(
      JSON.stringify({
        updatedAt: MARKET_META?.updatedAt || new Date().toISOString(),
        servedAt: new Date().toISOString(),
        usdTwdRate: MARKET_META?.usdTwdRate ?? null,
        marketMeta: MARKET_META ?? null,
        edge: {
          region: context?.server?.region ?? "local",
          country: context?.geo?.country?.code ?? null,
        },
        scenario: scenarioMeta,
        company: withValuationPrices(company),
        connectedLinks,
      }),
      { status: 200, headers }
    );
  }

  // Filtered market list mode
  let companies = COMPANIES.map(withValuationPrices);
  if (marketParam === "US" || marketParam === "TW") {
    companies = companies.filter((c) => c.market === marketParam);
  }
  if (buyOnly) {
    companies = companies.filter((c) => c.buySignal === true);
  }

  const companyIds = new Set(companies.map((c) => c.id));
  const links = allLinks.filter(
    (l) => companyIds.has(l.from) || companyIds.has(l.to)
  );

  const jammedCount = links.filter((l) => l.status === "jammed").length;
  const fastCount = links.filter((l) => l.status === "fast").length;
  const avgSpeedKmh = links.length
    ? Math.round(
        (links.reduce((acc, l) => acc + l.speedKmh, 0) / links.length) * 10
      ) / 10
    : 0;

  const payload = {
    updatedAt: MARKET_META?.updatedAt || new Date().toISOString(),
    servedAt: new Date().toISOString(),
    usdTwdRate: MARKET_META?.usdTwdRate ?? null,
    marketMeta: MARKET_META ?? null,
    edge: {
      region: context?.server?.region ?? "local",
      country: context?.geo?.country?.code ?? null,
    },
    filters: {
      market: marketParam === "US" || marketParam === "TW" ? marketParam : "ALL",
      buyOnly,
      scenario: scenarioKey,
    },
    scenario: scenarioMeta,
    summary: {
      totalCompanies: companies.length,
      usCount: companies.filter((c) => c.market === "US").length,
      twCount: companies.filter((c) => c.market === "TW").length,
      buySignalCount: companies.filter((c) => c.buySignal).length,
      totalLinks: links.length,
      jammedRoutes: jammedCount,
      fastRoutes: fastCount,
      avgSpeedKmh,
    },
    companies,
    links,
  };

  return new Response(JSON.stringify(payload), { status: 200, headers });
};

export const config = {
  path: "/api/market",
  method: "GET",
  cache: "manual",
};
