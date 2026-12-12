/**
 * js/ui.js
 * Dark glassmorphism HUD, Inspector Drawer, Scenario & Layer Controls,
 * Quick Directory, Correlation Evaluation, and Hover Tooltip in Traditional Chinese.
 */

import {
  CORRELATION_META,
  classifyCorrelation,
  getCompanyCorrelation as defaultGetCompanyCorrelation,
  getLinkCorrelation as defaultGetLinkCorrelation,
} from './correlations.js';
import {
  LEVERAGE_META,
  classifyLeverage,
  getCompanyLeverage as defaultGetCompanyLeverage,
} from './leverage.js';

const VALUATION_META = {
  expensive: { label: '昂貴', cls: 'badge-expensive', dot: 'dot-expensive' },
  fair: { label: '適中', cls: 'badge-fair', dot: 'dot-fair' },
  cheap: { label: '便宜', cls: 'badge-cheap', dot: 'dot-cheap' },
};

const STATUS_META = {
  jammed: { label: '缺貨塞車', cls: 'badge-jammed', bar: 'jammed' },
  moderate: { label: '正常流速', cls: 'badge-moderate', bar: 'moderate' },
  fast: { label: '需求強勁高速', cls: 'badge-fast', bar: 'fast' },
};

const DEFAULT_SCENARIO_LABELS = {
  normal: { name: '常態市場', desc: '供需大致平衡，AI 關鍵節點維持高速成長。' },
  ai_boom: { name: 'AI 缺貨塞車潮', desc: 'AI 算力與先進封裝需求暴增，關鍵供應鏈出現嚴重缺貨塞車。' },
  slowdown: { name: '景氣循環降溫', desc: '終端需求放緩，庫存去化使多數路段車速放慢。' },
};

function formatCorrValue(r, decimals = 2) {
  const num = Number(r);
  if (r == null || !Number.isFinite(num)) return 'N/A';
  return `${num >= 0 ? '+' : ''}${num.toFixed(decimals)}`;
}

function renderCorrBipolarBar(r, barCls = 'neutral') {
  const num = Number(r);
  const clamped = Number.isFinite(num) ? Math.max(-1, Math.min(1, num)) : 0;
  const widthPct = Math.abs(clamped) * 50;
  const leftPct = clamped >= 0 ? 50 : 50 - widthPct;
  return `<div class="corr-bar-track" aria-hidden="true">
    <div class="corr-bar-zero"></div>
    <div class="corr-bar-fill ${escapeHtml(barCls)}" style="left:${leftPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%"></div>
  </div>`;
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeScenarios(rawScenarios) {
  if (Array.isArray(rawScenarios)) {
    return rawScenarios.map((s) => ({
      id: s.id,
      name: s.nameZh || s.label || s.name || DEFAULT_SCENARIO_LABELS[s.id]?.name || s.id,
      description: s.description || s.desc || DEFAULT_SCENARIO_LABELS[s.id]?.desc || '',
    }));
  }
  if (rawScenarios && typeof rawScenarios === 'object') {
    return Object.entries(rawScenarios).map(([key, val]) => {
      if (typeof val === 'string') {
        return {
          id: key,
          name: val,
          description: DEFAULT_SCENARIO_LABELS[key]?.desc || '',
        };
      }
      const id = val?.id || key;
      return {
        id,
        name: val?.nameZh || val?.label || val?.name || DEFAULT_SCENARIO_LABELS[id]?.name || id,
        description: val?.description || val?.desc || DEFAULT_SCENARIO_LABELS[id]?.desc || '',
      };
    });
  }
  return Object.entries(DEFAULT_SCENARIO_LABELS).map(([id, info]) => ({
    id,
    name: info.name,
    description: info.desc,
  }));
}

function formatCurrencyValue(amount, currency) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '-';
  if (currency === 'TWD') {
    return `NT$ ${num.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`;
  }
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatPrice(company) {
  if (!company) return '-';
  return formatCurrencyValue(company.price, company.currency);
}

function roundNativePrice(val, currency) {
  if (!Number.isFinite(val)) return null;
  if (currency === 'TWD') {
    return val >= 100 ? Math.round(val) : Math.round(val * 10) / 10;
  }
  return Math.round(val * 100) / 100;
}

function formatSignedPct(pct) {
  const num = Number(pct);
  if (!Number.isFinite(num)) return '';
  return `${num >= 0 ? '+' : ''}${num.toFixed(1)}%`;
}

function resolveValuationPrices(company) {
  if (!company) {
    return {
      mode: 'fair',
      currency: 'USD',
      fairPrice: null,
      targetPrice: null,
      upsidePct: null,
      cheapBuyPrice: null,
      pullbackPct: null,
    };
  }

  const price = Number(company.price);
  const pe = Number(company.pe);
  const fairPE = Number(company.fairPE);
  const currency = company.currency || (company.market === 'TW' ? 'TWD' : 'USD');
  const validPrice = Number.isFinite(price) && price > 0;

  const fairPrice =
    company.fairPrice != null && Number.isFinite(Number(company.fairPrice)) && Number(company.fairPrice) > 0
      ? Number(company.fairPrice)
      : validPrice && Number.isFinite(pe) && pe > 0 && Number.isFinite(fairPE) && fairPE > 0
        ? roundNativePrice(price * (fairPE / pe), currency)
        : validPrice
          ? roundNativePrice(price, currency)
          : null;

  const isCheapOrBuy = company.buySignal === true || company.valuation === 'cheap';
  const isExpensive = !isCheapOrBuy && company.valuation === 'expensive';
  const mode = isCheapOrBuy ? 'cheap' : isExpensive ? 'expensive' : 'fair';

  let targetPrice =
    company.targetPrice != null && Number.isFinite(Number(company.targetPrice))
      ? Number(company.targetPrice)
      : null;
  let cheapBuyPrice =
    company.cheapBuyPrice != null && Number.isFinite(Number(company.cheapBuyPrice))
      ? Number(company.cheapBuyPrice)
      : null;

  if (validPrice && fairPrice != null) {
    if (mode === 'cheap') {
      if (targetPrice == null) {
        targetPrice = roundNativePrice(Math.max(fairPrice, price * 1.12), currency);
      }
    } else if (mode === 'expensive') {
      if (cheapBuyPrice == null) {
        cheapBuyPrice = roundNativePrice(Math.min(fairPrice * 0.88, price * 0.85), currency);
      }
    } else {
      if (targetPrice == null) {
        targetPrice = roundNativePrice(Math.max(fairPrice * 1.08, price * 1.05), currency);
      }
      if (cheapBuyPrice == null) {
        cheapBuyPrice = roundNativePrice(Math.min(fairPrice * 0.88, price * 0.90), currency);
      }
    }
  }

  const upsidePct =
    company.upsidePct != null && Number.isFinite(Number(company.upsidePct))
      ? Number(company.upsidePct)
      : targetPrice != null && validPrice
        ? Math.round(((targetPrice - price) / price) * 1000) / 10
        : null;

  const pullbackPct =
    company.pullbackPct != null && Number.isFinite(Number(company.pullbackPct))
      ? Number(company.pullbackPct)
      : cheapBuyPrice != null && validPrice
        ? Math.round(((cheapBuyPrice - price) / price) * 1000) / 10
        : null;

  return {
    mode,
    currency,
    fairPrice,
    targetPrice,
    upsidePct,
    cheapBuyPrice,
    pullbackPct,
  };
}

function formatTaipeiTime(isoStr) {
  if (!isoStr) return '--';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.month}/${map.day} ${hour}:${map.minute} 台北`;
}

function formatSpeedPct(speedKmh) {
  return Math.max(4, Math.min(100, Math.round((Number(speedKmh || 0) / 120) * 100)));
}

export function initUI({
  companies = [],
  links = [],
  scenarios = null,
  initialScenario = 'normal',
  marketMeta = null,
  correlationMeta = CORRELATION_META,
  getCompanyById,
  getLinkCorrelation = defaultGetLinkCorrelation,
  getCompanyCorrelation = defaultGetCompanyCorrelation,
  getCompanyLeverage = defaultGetCompanyLeverage,
  onMarketFilterChange,
  onCameraPreset,
  onRoadVisibilityChange,
  onBuildingLabelsToggle,
  onSpeedLabelsToggle,
  onScenarioChange,
  onSelectCompany,
  onSelectLink,
  onClearSelection,
}) {
  let currentLinks = links;
  let currentScenarioId = initialScenario;
  let currentMarketMeta = marketMeta;
  const corrWindowDays = correlationMeta?.windowDays || 90;
  let activeInspector = null; // { type: 'company'|'link', id: string }
  let dirTab = 'buy';
  let dirQuery = '';

  // DOM References
  const elTopbar = document.querySelector('.hud-topbar');
  const elStatCompanies = document.getElementById('stat-companies');
  const elStatBuy = document.getElementById('stat-buy-count');
  const elStatJam = document.getElementById('stat-jam-count');
  const elStatSyncPill = document.getElementById('stat-sync-pill');
  const elStatUpdatedAt = document.getElementById('stat-updated-at');
  const elStatFxRate = document.getElementById('stat-fx-rate');

  const elMarketGroup = document.getElementById('market-filter-group');
  const elCameraGroup = document.getElementById('camera-preset-group');

  const elControlPanel = document.getElementById('control-panel');
  const elControlBody = document.getElementById('control-panel-body');
  const elBtnTogglePanel = document.getElementById('btn-toggle-panel');

  const elToggleSupply = document.getElementById('toggle-supply');
  const elToggleDemand = document.getElementById('toggle-demand');
  const elToggleBuildingLabels = document.getElementById('toggle-building-labels');
  const elToggleSpeedLabels = document.getElementById('toggle-speed-labels');

  const elScenarioPills = document.getElementById('scenario-pills');
  const elScenarioDesc = document.getElementById('scenario-desc');

  const elBtnToggleDir = document.getElementById('btn-toggle-directory');
  const elDirChevron = document.getElementById('directory-chevron');
  const elDirBody = document.getElementById('directory-body');
  const elDirSearch = document.getElementById('directory-search');
  const elDirList = document.getElementById('directory-list');

  const elBtnToggleLegend = document.getElementById('btn-toggle-legend');
  const elLegendBody = document.getElementById('legend-body');

  const elDrawer = document.getElementById('inspector-drawer');
  const elDrawerKicker = document.getElementById('inspector-kicker');
  const elDrawerContent = document.getElementById('inspector-content');
  const elBtnCloseInspector = document.getElementById('btn-close-inspector');

  const elTooltip = document.getElementById('hover-tooltip');

  const normalizedScenarios = normalizeScenarios(scenarios);

  // ------------------------------------------------------------------
  // Summary Badges & Live Market Sync Metadata
  // ------------------------------------------------------------------
  function syncTopbarHeight() {
    if (!elTopbar || typeof document === 'undefined') return;
    const rect = elTopbar.getBoundingClientRect();
    if (rect.height > 0) {
      document.documentElement.style.setProperty('--topbar-height', `${Math.ceil(rect.bottom)}px`);
    }
  }

  function setMarketMeta(meta) {
    currentMarketMeta = meta || null;
    const updatedAt = currentMarketMeta?.updatedAt || null;
    const fxRate = Number(currentMarketMeta?.usdTwdRate);

    if (elStatUpdatedAt) {
      elStatUpdatedAt.textContent = formatTaipeiTime(updatedAt);
      if (updatedAt) elStatUpdatedAt.dataset.updatedAt = updatedAt;
    }
    if (elStatFxRate) {
      elStatFxRate.textContent = Number.isFinite(fxRate) && fxRate > 0 ? fxRate.toFixed(2) : '--';
      if (Number.isFinite(fxRate) && fxRate > 0) elStatFxRate.dataset.fxRate = String(fxRate);
    }
    if (elStatSyncPill && updatedAt) {
      elStatSyncPill.title = `報價更新：${currentMarketMeta?.updatedAtTaipei || formatTaipeiTime(updatedAt)} | USD/TWD ${
        Number.isFinite(fxRate) && fxRate > 0 ? fxRate.toFixed(4) : '--'
      }`;
    }
    syncTopbarHeight();
  }

  function updateSummary(compList = companies, linkList = currentLinks) {
    const usCount = compList.filter((c) => c.market === 'US').length;
    const twCount = compList.filter((c) => c.market === 'TW').length;
    const buyCount = compList.filter((c) => c.buySignal).length;
    const jamCount = linkList.filter((l) => l.status === 'jammed' || l.speedKmh < 30).length;

    if (elStatCompanies) elStatCompanies.textContent = `美股 ${usCount} · 台股 ${twCount}`;
    if (elStatBuy) elStatBuy.textContent = `${buyCount} 檔`;
    if (elStatJam) elStatJam.textContent = `${jamCount} 條`;
    syncTopbarHeight();
  }

  // ------------------------------------------------------------------
  // Scenarios UI
  // ------------------------------------------------------------------
  function renderScenarios() {
    if (!elScenarioPills) return;
    elScenarioPills.innerHTML = normalizedScenarios
      .map((sc) => {
        const active = sc.id === currentScenarioId ? 'active' : '';
        const icon = sc.id === 'ai_boom' ? '🔥' : sc.id === 'slowdown' ? '❄️' : '⚖️';
        return `<button type="button" class="scenario-btn ${active}" data-scenario="${escapeHtml(sc.id)}">
          <span>${icon} ${escapeHtml(sc.name)}</span>
          <span class="scenario-check">${active ? '●' : '○'}</span>
        </button>`;
      })
      .join('');

    const activeObj = normalizedScenarios.find((s) => s.id === currentScenarioId);
    if (elScenarioDesc) {
      elScenarioDesc.textContent = activeObj?.description || '';
    }
  }

  elScenarioPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.scenario-btn');
    if (!btn) return;
    const scId = btn.dataset.scenario;
    if (!scId || scId === currentScenarioId) return;
    currentScenarioId = scId;
    renderScenarios();
    onScenarioChange?.(scId);
  });

  // ------------------------------------------------------------------
  // Market Filter & Camera Presets
  // ------------------------------------------------------------------
  function setActiveMarketFilter(filter) {
    elMarketGroup?.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === filter);
    });
  }

  function setActiveCameraPreset(preset) {
    elCameraGroup?.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === preset);
    });
  }

  elMarketGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const filter = btn.dataset.filter;
    setActiveMarketFilter(filter);
    onMarketFilterChange?.(filter);
  });

  elCameraGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const preset = btn.dataset.preset;
    setActiveCameraPreset(preset);
    onCameraPreset?.(preset);
  });

  // ------------------------------------------------------------------
  // Layer Toggles
  // ------------------------------------------------------------------
  function emitRoadVisibility() {
    onRoadVisibilityChange?.({
      supply: Boolean(elToggleSupply?.checked),
      demand: Boolean(elToggleDemand?.checked),
    });
  }

  elToggleSupply?.addEventListener('change', emitRoadVisibility);
  elToggleDemand?.addEventListener('change', emitRoadVisibility);
  elToggleBuildingLabels?.addEventListener('change', () => {
    onBuildingLabelsToggle?.(Boolean(elToggleBuildingLabels.checked));
  });
  elToggleSpeedLabels?.addEventListener('change', () => {
    onSpeedLabelsToggle?.(Boolean(elToggleSpeedLabels.checked));
  });

  // ------------------------------------------------------------------
  // Collapsible Panels (Control Panel, Legend, Directory)
  // ------------------------------------------------------------------
  elBtnTogglePanel?.addEventListener('click', () => {
    const collapsed = elControlBody.classList.toggle('collapsed');
    elBtnTogglePanel.textContent = collapsed ? '▸' : '▾';
    elBtnTogglePanel.setAttribute('aria-expanded', String(!collapsed));
  });

  elBtnToggleLegend?.addEventListener('click', () => {
    const collapsed = elLegendBody.classList.toggle('collapsed');
    elBtnToggleLegend.textContent = collapsed ? '▸' : '▾';
    elBtnToggleLegend.setAttribute('aria-expanded', String(!collapsed));
  });

  elBtnToggleDir?.addEventListener('click', () => {
    const collapsed = elDirBody.classList.toggle('collapsed');
    elDirChevron.textContent = collapsed ? '▸' : '▾';
    elBtnToggleDir.setAttribute('aria-expanded', String(!collapsed));
  });

  // ------------------------------------------------------------------
  // Quick Directory / Blue-Flag Buy List
  // ------------------------------------------------------------------
  function renderDirectory() {
    if (!elDirList) return;
    const q = dirQuery.trim().toLowerCase();
    const list = companies.filter((c) => {
      if (dirTab === 'buy' && !c.buySignal) return false;
      if (!q) return true;
      return (
        c.ticker.toLowerCase().includes(q) ||
        (c.nameZh && c.nameZh.toLowerCase().includes(q)) ||
        (c.name && c.name.toLowerCase().includes(q))
      );
    });

    if (list.length === 0) {
      elDirList.innerHTML = `<div class="insp-subname" style="padding:8px 4px;text-align:center;">找不到符合的企業</div>`;
      return;
    }

    elDirList.innerHTML = list
      .map((c) => {
        const valMeta = VALUATION_META[c.valuation] || VALUATION_META.fair;
        const vp = resolveValuationPrices(c);
        let dirPriceHtml = '';
        if (vp.mode === 'cheap' && vp.targetPrice != null) {
          dirPriceHtml = `<span class="dir-price-tag dir-price-target" title="目標價">🎯 ${escapeHtml(formatCurrencyValue(vp.targetPrice, vp.currency))}</span>`;
        } else if (vp.mode === 'expensive' && vp.cheapBuyPrice != null) {
          dirPriceHtml = `<span class="dir-price-tag dir-price-cheap" title="便宜買進價">💰 ${escapeHtml(formatCurrencyValue(vp.cheapBuyPrice, vp.currency))}</span>`;
        } else if (vp.mode === 'fair' && vp.cheapBuyPrice != null) {
          dirPriceHtml = `<span class="dir-price-tag dir-price-fair" title="便宜買進參考價">買點 ${escapeHtml(formatCurrencyValue(vp.cheapBuyPrice, vp.currency))}</span>`;
        }

        return `<button type="button" class="dir-item" data-company-id="${escapeHtml(c.id)}">
          <div class="dir-item-left">
            <span class="dot ${valMeta.dot}"></span>
            <div class="dir-item-meta">
              <div class="dir-item-name">${escapeHtml(c.nameZh || c.name)}</div>
              <div class="dir-item-ticker">${escapeHtml(c.ticker)} · ${c.market === 'TW' ? '台股' : '美股'}</div>
            </div>
          </div>
          <div class="dir-item-right">
            <div class="dir-item-pe">
              <span>PE ${escapeHtml(String(c.pe))}</span>
              ${c.buySignal ? '<span class="flag-mini" title="藍旗買進">⚑</span>' : ''}
            </div>
            ${dirPriceHtml}
          </div>
        </button>`;
      })
      .join('');
  }

  document.querySelectorAll('.dir-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      dirTab = tab.dataset.dirTab;
      document.querySelectorAll('.dir-tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.dirTab === dirTab);
      });
      renderDirectory();
    });
  });

  elDirSearch?.addEventListener('input', (e) => {
    dirQuery = e.target.value || '';
    renderDirectory();
  });

  elDirList?.addEventListener('click', (e) => {
    const item = e.target.closest('.dir-item');
    if (!item) return;
    const id = item.dataset.companyId;
    if (id) onSelectCompany?.(id);
  });

  // ------------------------------------------------------------------
  // Right-Side Inspector Drawer
  // ------------------------------------------------------------------
  function openDrawer() {
    elDrawer?.classList.add('open');
    elDrawer?.setAttribute('aria-hidden', 'false');
    elControlPanel?.classList.add('hidden-by-inspector');
  }

  function closeInspector(notify = false) {
    activeInspector = null;
    elDrawer?.classList.remove('open');
    elDrawer?.setAttribute('aria-hidden', 'true');
    elControlPanel?.classList.remove('hidden-by-inspector');
    if (notify) onClearSelection?.();
  }

  elBtnCloseInspector?.addEventListener('click', () => closeInspector(true));

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeInspector) {
      closeInspector(true);
    }
  });

  function renderConnectedRoadList(companyId, roadType, linkList) {
    const matching = linkList.filter(
      (l) => l.type === roadType && (l.from === companyId || l.to === companyId)
    );
    if (matching.length === 0) {
      return `<div class="insp-subname" style="padding:4px 0;">目前無直接連結的${roadType === 'supply' ? '供應鏈' : '需求鏈'}道路</div>`;
    }

    return `<div class="road-list">
      ${matching
        .map((l) => {
          const isOutgoing = l.from === companyId;
          const partnerId = isOutgoing ? l.to : l.from;
          const partner = getCompanyById ? getCompanyById(partnerId) : null;
          const partnerLabel = partner ? `${partner.nameZh || partner.name} (${partner.ticker})` : partnerId;
          const dirText = isOutgoing ? '→ 輸出至' : '← 來自';
          const stMeta = STATUS_META[l.status] || STATUS_META.moderate;
          const pct = formatSpeedPct(l.speedKmh);
          const linkCorr = getLinkCorrelation ? getLinkCorrelation(l.id) : null;
          const corrPillHtml = linkCorr
            ? `<span class="corr-pill ${linkCorr.cls}" title="近 ${corrWindowDays} 交易日股價報酬率 Pearson 相關係數：${escapeHtml(linkCorr.label)} (n=${linkCorr.n})">r ${escapeHtml(formatCorrValue(linkCorr.r, 2))}</span>`
            : '';

          return `<div class="road-card" data-fly-company="${escapeHtml(partnerId)}" data-link-id="${escapeHtml(l.id)}">
            <div class="road-card-top">
              <div class="road-partner"><span class="road-dir">${dirText}</span>${escapeHtml(partnerLabel)}</div>
              <div class="road-card-badges">
                ${corrPillHtml}
                <span class="badge ${stMeta.cls}">${stMeta.label}</span>
              </div>
            </div>
            <div class="road-label-text">${escapeHtml(l.label || '')}</div>
            <div class="speed-row">
              <div class="speed-bar-track">
                <div class="speed-bar-fill ${stMeta.bar}" style="width:${pct}%"></div>
              </div>
              <span class="speed-val ${stMeta.bar}">${Math.round(l.speedKmh)} km/h</span>
            </div>
          </div>`;
        })
        .join('')}
    </div>`;
  }

  function renderCorrelationPeerRows(peers) {
    if (!Array.isArray(peers) || peers.length === 0) {
      return '<div class="insp-subname" style="padding:4px 0;">暫無足夠歷史交易資料</div>';
    }
    return `<div class="corr-peer-list">
      ${peers
        .map((peer) => {
          const comp = getCompanyById ? getCompanyById(peer.id) : null;
          const name = comp ? comp.nameZh || comp.name : peer.id;
          const ticker = comp ? comp.ticker : peer.id;
          const marketTag = comp?.market === 'TW' ? '台' : '美';
          const clsInfo = classifyCorrelation(peer.r);
          return `<button type="button" class="corr-peer-row" data-fly-company="${escapeHtml(peer.id)}" title="${escapeHtml(clsInfo.label)} · 近 ${peer.n} 個對齊交易日">
            <div class="corr-peer-left">
              <div class="corr-peer-name">
                <span>${escapeHtml(name)}</span>
                ${peer.isLinked ? '<span class="corr-linked-tag">供需鏈</span>' : ''}
              </div>
              <div class="corr-peer-ticker">${escapeHtml(ticker)} · ${marketTag}</div>
            </div>
            <div class="corr-peer-right">
              ${renderCorrBipolarBar(peer.r, clsInfo.barCls)}
              <span class="corr-val corr-text-${clsInfo.barCls}">${escapeHtml(formatCorrValue(peer.r, 2))}</span>
            </div>
          </button>`;
        })
        .join('')}
    </div>`;
  }

  function renderCompanyCorrelationSection(companyId) {
    const profile = getCompanyCorrelation ? getCompanyCorrelation(companyId) : null;
    if (!profile) return '';

    const avgCls = profile.avgClassification || classifyCorrelation(profile.avgLinkCorr);
    const avgBadgeHtml =
      profile.avgLinkCorr != null
        ? `<span class="badge ${avgCls.cls}" data-testid="company-avg-corr">供需平均 r ${escapeHtml(formatCorrValue(profile.avgLinkCorr, 2))} · ${escapeHtml(avgCls.shortLabel)}</span>`
        : '<span class="badge corr-badge-neutral">無直接供需連線</span>';

    return `<div class="corr-section" data-testid="company-correlation-section">
      <div class="corr-section-header">
        <span class="corr-section-title">📊 相關係數評估 (${corrWindowDays}D)</span>
        ${avgBadgeHtml}
      </div>
      <div class="corr-section-sub">近 ${corrWindowDays} 交易日報酬率 Pearson r（美台跨市場已對齊次日）· 點擊個股飛往檢視</div>
      <div class="corr-group">
        <div class="corr-group-label">高度連動個股 Top ${profile.topPositive?.length || 0}（高正相關）</div>
        ${renderCorrelationPeerRows(profile.topPositive)}
      </div>
      <div class="corr-group">
        <div class="corr-group-label">低相關 / 背離個股 Top ${profile.topDivergent?.length || 0}</div>
        ${renderCorrelationPeerRows(profile.topDivergent)}
      </div>
    </div>`;
  }

  function showCompanyInspector(company, linkList = currentLinks) {
    if (!company || !elDrawerContent) return;
    activeInspector = { type: 'company', id: company.id };
    if (elDrawerKicker) elDrawerKicker.textContent = '企業建築檢視 · COMPANY';

    const valMeta = VALUATION_META[company.valuation] || VALUATION_META.fair;
    const marketBadge =
      company.market === 'TW'
        ? '<span class="badge badge-tw">台股 TW</span>'
        : '<span class="badge badge-us">美股 US</span>';

    const buyBannerHtml = company.buySignal
      ? `<div class="buy-banner">
          <div class="buy-banner-title">⚑ 藍旗買進訊號 · 便宜具投資價值</div>
          <div class="buy-banner-reason">${escapeHtml(company.buyReason || '目前估值低於合理區間，基本面穩健。')}</div>
        </div>`
      : '';

    const vp = resolveValuationPrices(company);
    let priceGuidanceHtml = '';
    if (vp.mode === 'cheap' && vp.targetPrice != null) {
      const pctText = formatSignedPct(vp.upsidePct);
      const fairSub =
        vp.fairPrice != null
          ? `依合理本益比 ${escapeHtml(String(company.fairPE || '-'))}x 推估合理價 ${escapeHtml(formatCurrencyValue(vp.fairPrice, vp.currency))}`
          : '目前股價低於合理估值區間';
      priceGuidanceHtml = `<div class="price-guidance-card guidance-cheap" data-testid="price-guidance-card" data-guidance-mode="cheap">
        <div class="guidance-top">
          <span class="guidance-title">🎯 目標價</span>
          ${pctText ? `<span class="guidance-badge guidance-badge-up">${escapeHtml(pctText)} 潛在空間</span>` : ''}
        </div>
        <div class="guidance-price-row">
          <span class="guidance-price">${escapeHtml(formatCurrencyValue(vp.targetPrice, vp.currency))}</span>
          <span class="guidance-current">現價 ${escapeHtml(formatPrice(company))}</span>
        </div>
        <div class="guidance-note">${fairSub}</div>
      </div>`;
    } else if (vp.mode === 'expensive' && vp.cheapBuyPrice != null) {
      const pctText = formatSignedPct(vp.pullbackPct);
      const fairSub =
        vp.fairPrice != null
          ? `合理估值約 ${escapeHtml(formatCurrencyValue(vp.fairPrice, vp.currency))} · 預留安全邊際等待拉回`
          : '目前本益比偏高，建議等待估值修正';
      priceGuidanceHtml = `<div class="price-guidance-card guidance-expensive" data-testid="price-guidance-card" data-guidance-mode="expensive">
        <div class="guidance-top">
          <span class="guidance-title">💰 便宜買進價</span>
          ${pctText ? `<span class="guidance-badge guidance-badge-down">${escapeHtml(pctText)} 建議等待回檔</span>` : ''}
        </div>
        <div class="guidance-price-row">
          <span class="guidance-price">${escapeHtml(formatCurrencyValue(vp.cheapBuyPrice, vp.currency))}</span>
          <span class="guidance-current">現價 ${escapeHtml(formatPrice(company))}</span>
        </div>
        <div class="guidance-note">${fairSub}</div>
      </div>`;
    } else if (vp.targetPrice != null || vp.cheapBuyPrice != null) {
      const upText = formatSignedPct(vp.upsidePct);
      const downText = formatSignedPct(vp.pullbackPct);
      priceGuidanceHtml = `<div class="price-guidance-card guidance-fair" data-testid="price-guidance-card" data-guidance-mode="fair">
        <div class="guidance-top">
          <span class="guidance-title">⚖️ 估值區間參考價</span>
          <span class="guidance-badge guidance-badge-fair">合理區間</span>
        </div>
        <div class="guidance-dual-grid">
          <div class="guidance-dual-col">
            <span class="guidance-dual-label">🎯 合理目標價</span>
            <span class="guidance-dual-price">${escapeHtml(formatCurrencyValue(vp.targetPrice, vp.currency))}</span>
            ${upText ? `<span class="guidance-dual-pct pct-up">${escapeHtml(upText)} 潛在空間</span>` : ''}
          </div>
          <div class="guidance-dual-col">
            <span class="guidance-dual-label">💰 便宜買進參考價</span>
            <span class="guidance-dual-price">${escapeHtml(formatCurrencyValue(vp.cheapBuyPrice, vp.currency))}</span>
            ${downText ? `<span class="guidance-dual-pct pct-down">${escapeHtml(downText)} 建議回檔</span>` : ''}
          </div>
        </div>
      </div>`;
    }

    const usdSub =
      company.currency === 'TWD' && company.priceUSD != null
        ? `<span class="metric-sub">≈ US$ ${Number(company.priceUSD).toFixed(2)}</span>`
        : `<span class="metric-sub">US$ ${Number(company.priceUSD ?? company.price).toFixed(2)} · 高度反映股價</span>`;

    const updatedLabel = currentMarketMeta?.updatedAt
      ? formatTaipeiTime(currentMarketMeta.updatedAt)
      : '--';
    const fxLabel =
      Number.isFinite(Number(currentMarketMeta?.usdTwdRate)) && Number(currentMarketMeta?.usdTwdRate) > 0
        ? ` · USD/TWD ${Number(currentMarketMeta.usdTwdRate).toFixed(2)}`
        : '';

    const peDiff = company.fairPE ? `${company.pe}x / 合理 ${company.fairPE}x` : `${company.pe}x`;
    const correlationSectionHtml = renderCompanyCorrelationSection(company.id);

    const lev = getCompanyLeverage ? getCompanyLeverage(company.id) : null;
    const levRisk = lev?.risk || classifyLeverage(lev);
    const deValueText = lev?.negativeEquity
      ? '負淨值'
      : lev?.debtToEquityPct != null
        ? `${Number(lev.debtToEquityPct).toFixed(1)}%`
        : '-';
    const drValueText =
      lev?.debtRatioPct != null ? `${Number(lev.debtRatioPct).toFixed(1)}%` : '-';
    const levDateSub = lev?.asOfDate
      ? `有息負債/淨值 · ${lev.periodType === 'annual' ? '年報' : '季報'} ${lev.asOfDate}`
      : '有息負債 / 股東權益';
    const drSub =
      lev?.financingDebtRatioPct != null
        ? `總負債/總資產 · 融資佔資產 ${Number(lev.financingDebtRatioPct).toFixed(1)}%`
        : '總負債 / 總資產';

    elDrawerContent.innerHTML = `
      <div class="insp-title-block">
        <div class="insp-badges">
          ${marketBadge}
          <span class="badge ${valMeta.cls}">估值：${valMeta.label}</span>
          ${company.sector ? `<span class="badge badge-sector">${escapeHtml(company.sector)}</span>` : ''}
        </div>
        <div class="insp-name">${escapeHtml(company.nameZh || company.name)}</div>
        <div class="insp-subname">${escapeHtml(company.ticker)} · ${escapeHtml(company.name || '')}</div>
        <div class="insp-subname" data-testid="inspector-updated-at">報價更新：${escapeHtml(updatedLabel)}${escapeHtml(fxLabel)}</div>
      </div>

      ${buyBannerHtml}

      ${priceGuidanceHtml}

      <div class="metrics-grid">
        <div class="metric-card">
          <span class="metric-label">股價 (建築高度)</span>
          <span class="metric-value">${escapeHtml(formatPrice(company))}</span>
          ${usdSub}
        </div>
        <div class="metric-card">
          <span class="metric-label">本益比 P/E (建築寬度)</span>
          <span class="metric-value">${escapeHtml(String(company.pe))}x</span>
          <span class="metric-sub">${escapeHtml(peDiff)}</span>
        </div>
        <div class="metric-card">
          <span class="metric-label">股東權益報酬率 ROE</span>
          <span class="metric-value">${company.roe != null ? `${company.roe}%` : '-'}</span>
          <span class="metric-sub">獲利能力</span>
        </div>
        <div class="metric-card">
          <span class="metric-label">現金殖利率</span>
          <span class="metric-value">${company.dividendYield != null ? `${company.dividendYield}%` : '-'}</span>
          <span class="metric-sub">股息回報</span>
        </div>
        <div class="metric-card" data-testid="metric-debt-to-equity" title="${escapeHtml(levRisk.note)}">
          <div class="metric-label-row">
            <span class="metric-label">融資負債比 (D/E)</span>
            <span class="lev-pill ${levRisk.cls}">${escapeHtml(levRisk.label)}</span>
          </div>
          <span class="metric-value ${levRisk.textCls}">${escapeHtml(deValueText)}</span>
          <span class="metric-sub">${escapeHtml(levDateSub)}</span>
        </div>
        <div class="metric-card" data-testid="metric-debt-ratio" title="總負債佔總資產比率與有息融資佔總資產比率">
          <span class="metric-label">總負債比率</span>
          <span class="metric-value">${escapeHtml(drValueText)}</span>
          <span class="metric-sub">${escapeHtml(drSub)}</span>
        </div>
      </div>

      ${company.summary ? `<div class="insp-summary">${escapeHtml(company.summary)}</div>` : ''}

      ${correlationSectionHtml}

      <div>
        <div class="insp-section-title">
          <span><span class="swatch swatch-supply" style="margin-right:6px;"></span>連結供應鏈道路 (Supply)</span>
          <span class="insp-subname">點擊飛往合作企業</span>
        </div>
        ${renderConnectedRoadList(company.id, 'supply', linkList)}
      </div>

      <div>
        <div class="insp-section-title">
          <span><span class="swatch swatch-demand" style="margin-right:6px;"></span>連結需求鏈道路 (Demand)</span>
          <span class="insp-subname">點擊飛往關聯企業</span>
        </div>
        ${renderConnectedRoadList(company.id, 'demand', linkList)}
      </div>
    `;

    elDrawerContent.querySelectorAll('.road-card, .corr-peer-row').forEach((card) => {
      card.addEventListener('click', () => {
        const targetCompanyId = card.dataset.flyCompany;
        if (targetCompanyId) onSelectCompany?.(targetCompanyId);
      });
    });

    openDrawer();
  }

  function showRoadInspector(link) {
    if (!link || !elDrawerContent) return;
    activeInspector = { type: 'link', id: link.id };
    if (elDrawerKicker) elDrawerKicker.textContent = '供需道路檢視 · TRAFFIC LINK';

    const fromComp = getCompanyById ? getCompanyById(link.from) : null;
    const toComp = getCompanyById ? getCompanyById(link.to) : null;
    const fromTitle = fromComp ? `${fromComp.nameZh || fromComp.name} (${fromComp.ticker})` : link.from;
    const toTitle = toComp ? `${toComp.nameZh || toComp.name} (${toComp.ticker})` : link.to;

    const isSupply = link.type === 'supply';
    const typeBadge = isSupply
      ? '<span class="badge badge-supply">供應鏈 Supply</span>'
      : '<span class="badge badge-demand">需求鏈 Demand</span>';
    const stMeta = STATUS_META[link.status] || STATUS_META.moderate;
    const pct = formatSpeedPct(link.speedKmh);

    const linkCorr = getLinkCorrelation ? getLinkCorrelation(link.id) : null;
    const corrCls = linkCorr || classifyCorrelation(null);
    const isCrossMarket =
      fromComp && toComp && fromComp.market && toComp.market && fromComp.market !== toComp.market;
    const corrSampleText = linkCorr
      ? `樣本：近 ${linkCorr.n} 個對齊交易日${isCrossMarket ? '（美股收盤 → 次日台股）' : ''}`
      : '暫無足夠歷史交易日重疊樣本';

    const roadCorrHtml = `<div class="corr-road-box" data-testid="road-correlation-card">
      <div class="road-speed-big">
        <div>
          <div class="metric-label">上下游股價相關係數 (${corrWindowDays}D Pearson r)</div>
          <div class="corr-road-number corr-text-${corrCls.barCls}" data-testid="road-correlation-value">
            ${escapeHtml(formatCorrValue(linkCorr?.r, 3))}
          </div>
        </div>
        <span class="badge ${corrCls.cls}">${escapeHtml(corrCls.label)}</span>
      </div>
      ${renderCorrBipolarBar(linkCorr?.r, corrCls.barCls)}
      <div class="tt-row">
        <span>-1.0 (反向背離)</span>
        <span>0 (獨立)</span>
        <span>+1.0 (高度同向)</span>
      </div>
      <div class="corr-road-insight">${escapeHtml(corrCls.linkInsight)}</div>
      <div class="corr-road-meta">${escapeHtml(corrSampleText)}</div>
    </div>`;

    elDrawerContent.innerHTML = `
      <div class="insp-title-block">
        <div class="insp-badges">
          ${typeBadge}
          <span class="badge ${stMeta.cls}">${stMeta.label}</span>
        </div>
        <div class="insp-name" style="font-size:16px;">${escapeHtml(fromTitle)} → ${escapeHtml(toTitle)}</div>
        <div class="insp-subname">${escapeHtml(link.label || '')}</div>
      </div>

      <div class="road-speed-box">
        <div class="road-speed-big">
          <div>
            <div class="metric-label">即時供需車速</div>
            <div class="road-speed-number speed-val ${stMeta.bar}" style="text-align:left;">
              ${Math.round(link.speedKmh)}<small>km/h</small>
            </div>
          </div>
          <span class="badge ${stMeta.cls}">${stMeta.label}</span>
        </div>
        <div class="speed-bar-track" style="height:8px;">
          <div class="speed-bar-fill ${stMeta.bar}" style="width:${pct}%"></div>
        </div>
        <div class="tt-row">
          <span>0 km/h (嚴重缺貨塞車)</span>
          <span>120 km/h (極強需求)</span>
        </div>
      </div>

      ${roadCorrHtml}

      ${link.note ? `<div class="insp-summary">${escapeHtml(link.note)}</div>` : ''}

      <div>
        <div class="insp-section-title">快速飛往端點企業</div>
        <div class="jump-actions">
          <button type="button" class="jump-btn" data-jump-id="${escapeHtml(link.from)}">
            <span>起點 FROM</span>
            <strong>${escapeHtml(fromComp?.nameZh || link.from)}</strong>
          </button>
          <button type="button" class="jump-btn" data-jump-id="${escapeHtml(link.to)}">
            <span>終點 TO</span>
            <strong>${escapeHtml(toComp?.nameZh || link.to)}</strong>
          </button>
        </div>
      </div>
    `;

    elDrawerContent.querySelectorAll('.jump-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.jumpId;
        if (targetId) onSelectCompany?.(targetId);
      });
    });

    openDrawer();
  }

  // ------------------------------------------------------------------
  // Hover Tooltip
  // ------------------------------------------------------------------
  function showHoverTooltip(type, data, clientX, clientY) {
    if (!elTooltip || !data) return;

    if (type === 'company') {
      const valMeta = VALUATION_META[data.valuation] || VALUATION_META.fair;
      const vp = resolveValuationPrices(data);
      let ttGuidanceHtml = '';
      if (vp.mode === 'cheap' && vp.targetPrice != null) {
        const pct = formatSignedPct(vp.upsidePct);
        ttGuidanceHtml = `<div class="tt-guidance tt-guidance-cheap">🎯 目標價 ${escapeHtml(formatCurrencyValue(vp.targetPrice, vp.currency))}${pct ? ` (${escapeHtml(pct)})` : ''}</div>`;
      } else if (vp.mode === 'expensive' && vp.cheapBuyPrice != null) {
        const pct = formatSignedPct(vp.pullbackPct);
        ttGuidanceHtml = `<div class="tt-guidance tt-guidance-expensive">💰 便宜買進價 ${escapeHtml(formatCurrencyValue(vp.cheapBuyPrice, vp.currency))}${pct ? ` (${escapeHtml(pct)})` : ''}</div>`;
      } else if (vp.mode === 'fair' && vp.targetPrice != null && vp.cheapBuyPrice != null) {
        ttGuidanceHtml = `<div class="tt-guidance tt-guidance-fair">⚖️ 目標 ${escapeHtml(formatCurrencyValue(vp.targetPrice, vp.currency))} · 買點 ${escapeHtml(formatCurrencyValue(vp.cheapBuyPrice, vp.currency))}</div>`;
      }

      elTooltip.innerHTML = `
        <div class="tt-header">
          <span class="tt-title">${escapeHtml(data.nameZh || data.name)} (${escapeHtml(data.ticker)})</span>
          <span class="badge ${valMeta.cls}">${valMeta.label}</span>
        </div>
        <div class="tt-row"><span>股價</span><strong>${escapeHtml(formatPrice(data))}</strong></div>
        <div class="tt-row"><span>本益比 P/E</span><strong>${escapeHtml(String(data.pe))}x</strong></div>
        ${ttGuidanceHtml}
        ${data.buySignal ? '<div class="tt-flag">⚑ 藍旗：便宜適合買進</div>' : ''}
      `;
    } else if (type === 'link') {
      const fromComp = getCompanyById ? getCompanyById(data.from) : null;
      const toComp = getCompanyById ? getCompanyById(data.to) : null;
      const fromName = fromComp ? fromComp.ticker : data.from;
      const toName = toComp ? toComp.ticker : data.to;
      const stMeta = STATUS_META[data.status] || STATUS_META.moderate;
      const typeLabel = data.type === 'supply' ? '供應鏈' : '需求鏈';
      const linkCorr = getLinkCorrelation ? getLinkCorrelation(data.id) : null;
      const ttCorrRow = linkCorr
        ? `<div class="tt-row"><span>股價相關 (${corrWindowDays}D)</span><strong class="corr-text-${linkCorr.barCls}">r = ${escapeHtml(formatCorrValue(linkCorr.r, 2))} · ${escapeHtml(linkCorr.shortLabel)}</strong></div>`
        : '';
      elTooltip.innerHTML = `
        <div class="tt-header">
          <span class="tt-title">${escapeHtml(fromName)} → ${escapeHtml(toName)}</span>
          <span class="badge ${stMeta.cls}">${stMeta.label}</span>
        </div>
        <div class="tt-row"><span>${typeLabel}</span><strong>${escapeHtml(data.label || '')}</strong></div>
        <div class="tt-row"><span>即時車速</span><strong class="speed-val ${stMeta.bar}">${Math.round(data.speedKmh)} km/h</strong></div>
        ${ttCorrRow}
      `;
    }

    elTooltip.classList.add('visible');
    elTooltip.setAttribute('aria-hidden', 'false');

    const pad = 14;
    const rect = elTooltip.getBoundingClientRect();
    let x = clientX + pad;
    let y = clientY + pad;
    if (x + rect.width > window.innerWidth - 10) {
      x = clientX - rect.width - pad;
    }
    if (y + rect.height > window.innerHeight - 10) {
      y = clientY - rect.height - pad;
    }
    x = Math.max(8, x);
    y = Math.max(8, y);

    elTooltip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  function hideHoverTooltip() {
    if (!elTooltip) return;
    elTooltip.classList.remove('visible');
    elTooltip.setAttribute('aria-hidden', 'true');
  }

  // ------------------------------------------------------------------
  // Live Link Updates (when switching macro scenarios)
  // ------------------------------------------------------------------
  function setLinks(updatedLinks) {
    currentLinks = updatedLinks;
    updateSummary(companies, currentLinks);

    // Refresh open inspector live so speeds/status update immediately
    if (activeInspector?.type === 'company') {
      const comp = getCompanyById ? getCompanyById(activeInspector.id) : null;
      if (comp) showCompanyInspector(comp, currentLinks);
    } else if (activeInspector?.type === 'link') {
      const lnk = currentLinks.find((l) => l.id === activeInspector.id);
      if (lnk) showRoadInspector(lnk);
    }
  }

  // Initial render
  setMarketMeta(currentMarketMeta);
  updateSummary(companies, currentLinks);
  renderScenarios();
  renderDirectory();
  syncTopbarHeight();

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', syncTopbarHeight);
    window.requestAnimationFrame?.(syncTopbarHeight);
  }
  if (elTopbar && typeof ResizeObserver !== 'undefined') {
    const topbarObserver = new ResizeObserver(() => syncTopbarHeight());
    topbarObserver.observe(elTopbar);
  }
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    document.fonts.ready.then(syncTopbarHeight).catch(() => {});
  }

  return {
    updateSummary,
    setMarketMeta,
    syncTopbarHeight,
    setLinks,
    showCompanyInspector,
    showRoadInspector,
    closeInspector,
    showHoverTooltip,
    hideHoverTooltip,
    setActiveMarketFilter,
    setActiveCameraPreset,
  };
}
