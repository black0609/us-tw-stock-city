/**
 * js/main.js
 * Three.js Scene Orchestrator, Camera Fly-To, Raycaster Interaction,
 * and HUD Integration for 美台股 3D 供需鏈金融城市.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import {
  COMPANIES,
  MARKET_META,
  SCENARIOS,
  getLinksForScenario,
  getCompanyById,
  VALUATION_COLORS,
} from './data.js';
import { createCityEnvironment, createBuildings } from './buildings.js';
import { createRoadNetwork } from './roads.js';
import { initUI } from './ui.js';
import {
  CORRELATION_META,
  getCompanyCorrelation,
  getLinkCorrelation,
} from './correlations.js';
import {
  LEVERAGE_META,
  getCompanyLeverage,
} from './leverage.js';

// ==========================================================================
// 1. Scene, Renderer, Camera & Controls
// ==========================================================================
const container = document.getElementById('canvas-container');

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
  46,
  window.innerWidth / window.innerHeight,
  0.5,
  1050
);
camera.position.set(-6, 126, 212);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 20;
controls.maxDistance = 420;
controls.maxPolarAngle = Math.PI * 0.47; // Prevent clipping under ground
controls.minPolarAngle = 0.12;
controls.target.set(-6, 6, 0);
controls.update();

// ==========================================================================
// 2. Sync Live Prices from /api/market (Graceful fallback to ./data.js)
// ==========================================================================
let activeMarketMeta = MARKET_META ? { ...MARKET_META } : null;

async function hydrateMarketData() {
  if (typeof window === 'undefined' || window.location.protocol === 'file:') {
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);

  const apiUrl = window.location.hostname.endsWith('.github.io')
    ? './api/market.json'
    : '/api/market';

  try {
    const res = await fetch(apiUrl, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return;

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return;

    const payload = await res.json();
    if (Array.isArray(payload?.companies)) {
      const incomingById = new Map(payload.companies.map((c) => [c.id, c]));
      for (const comp of COMPANIES) {
        const fresh = incomingById.get(comp.id);
        if (!fresh) continue;
        if (typeof fresh.price === 'number' && Number.isFinite(fresh.price) && fresh.price > 0) {
          comp.price = fresh.price;
        }
        if (
          typeof fresh.priceUSD === 'number' &&
          Number.isFinite(fresh.priceUSD) &&
          fresh.priceUSD > 0
        ) {
          comp.priceUSD = fresh.priceUSD;
        }
      }
    }

    const metaFromApi = payload?.marketMeta || {};
    activeMarketMeta = {
      ...(activeMarketMeta || {}),
      ...metaFromApi,
      updatedAt: payload?.updatedAt || metaFromApi.updatedAt || activeMarketMeta?.updatedAt,
      usdTwdRate: payload?.usdTwdRate ?? metaFromApi.usdTwdRate ?? activeMarketMeta?.usdTwdRate,
    };
  } catch {
    // Gracefully fall back to bundled ./data.js without uncaught errors
  } finally {
    clearTimeout(timer);
  }
}

await hydrateMarketData();

// ==========================================================================
// 3. Build 3D World (Environment, Buildings, Roads)
// ==========================================================================
let currentScenario = 'normal';
let currentLinks = getLinksForScenario(currentScenario);
let roadVisibility = { supply: true, demand: true };
let selectedCompanyId = null;
let selectedLinkId = null;
let hoveredTarget = null; // { type: 'company'|'link', id: string }

const env = createCityEnvironment(scene);
const buildings = createBuildings(scene, COMPANIES);
const roads = createRoadNetwork(scene, COMPANIES, currentLinks);

// ==========================================================================
// 3. Smooth Camera Fly-To System
// ==========================================================================
const CAMERA_PRESETS = {
  overview: { pos: new THREE.Vector3(-6, 126, 212), target: new THREE.Vector3(-6, 6, 0) },
  us: { pos: new THREE.Vector3(-72, 82, 134), target: new THREE.Vector3(-70, 6, 4) },
  tw: { pos: new THREE.Vector3(65, 82, 134), target: new THREE.Vector3(63, 6, 4) },
};

let flyAnim = null;

function flyTo(targetPos, targetLookAt, duration = 0.95) {
  flyAnim = {
    startPos: camera.position.clone(),
    endPos: targetPos.clone(),
    startTarget: controls.target.clone(),
    endTarget: targetLookAt.clone(),
    elapsed: 0,
    duration,
  };
}

// Cancel camera fly-to if user grabs the viewport
controls.addEventListener('start', () => {
  flyAnim = null;
});

function toVec3(v, fallback = new THREE.Vector3()) {
  if (!v) return fallback.clone();
  if (v.isVector3) return v.clone();
  return new THREE.Vector3(v.x ?? 0, v.y ?? 0, v.z ?? 0);
}

function flyToCompany(companyId) {
  const comp = getCompanyById(companyId);
  if (!comp) return;

  const center = toVec3(
    buildings.getBuildingCenter?.(companyId),
    new THREE.Vector3(comp.position.x, 8, comp.position.z)
  );
  const top = toVec3(
    buildings.getBuildingTop?.(companyId),
    new THREE.Vector3(comp.position.x, 18, comp.position.z)
  );

  const lookAt = new THREE.Vector3(center.x, Math.max(center.y, top.y * 0.52), center.z);
  const sideOffset = comp.position.x < 0 ? 14 : -14;
  const heightOffset = Math.max(20, top.y + 12);
  const camPos = new THREE.Vector3(center.x + sideOffset, heightOffset, center.z + 32);

  flyTo(camPos, lookAt, 0.9);
}

function flyToLink(link) {
  if (!link) return;
  const fromComp = getCompanyById(link.from);
  const toComp = getCompanyById(link.to);
  if (!fromComp || !toComp) return;

  const midX = (fromComp.position.x + toComp.position.x) * 0.5;
  const midZ = (fromComp.position.z + toComp.position.z) * 0.5;
  const dist = Math.hypot(
    toComp.position.x - fromComp.position.x,
    toComp.position.z - fromComp.position.z
  );

  const lookAt = new THREE.Vector3(midX, 4, midZ);
  const camHeight = Math.max(28, Math.min(96, dist * 0.52 + 20));
  const camZ = midZ + Math.max(36, Math.min(135, dist * 0.68 + 26));
  flyTo(new THREE.Vector3(midX, camHeight, camZ), lookAt, 0.9);
}

function applyCameraPreset(preset) {
  if (preset === 'buy') {
    // Frame all blue-flag buy stocks & activate BUY filter highlight
    const buyCompanies = COMPANIES.filter((c) => c.buySignal);
    if (buyCompanies.length > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      buyCompanies.forEach((c) => {
        if (c.position.x < minX) minX = c.position.x;
        if (c.position.x > maxX) maxX = c.position.x;
        if (c.position.z < minZ) minZ = c.position.z;
        if (c.position.z > maxZ) maxZ = c.position.z;
      });
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const spanX = maxX - minX;
      const spanZ = maxZ - minZ;
      const dist = Math.max(115, Math.min(240, Math.max(spanX * 0.88, spanZ * 1.18) + 48));
      flyTo(
        new THREE.Vector3(cx, dist * 0.52, cz + dist * 0.86),
        new THREE.Vector3(cx, 6, cz),
        1.0
      );
    } else {
      flyTo(CAMERA_PRESETS.overview.pos, CAMERA_PRESETS.overview.target, 1.0);
    }
    buildings.setMarketFilter?.('BUY');
    ui.setActiveMarketFilter('BUY');
    return;
  }

  const targetPreset = CAMERA_PRESETS[preset] || CAMERA_PRESETS.overview;
  flyTo(targetPreset.pos, targetPreset.target, 1.0);
}

// ==========================================================================
// 4. Selection & State Coordination
// ==========================================================================
function selectCompany(companyId, shouldFly = true) {
  const company = getCompanyById(companyId);
  if (!company) return;

  selectedCompanyId = companyId;
  selectedLinkId = null;

  buildings.setSelected?.(companyId);
  roads.setSelectedLink?.(null);
  roads.setHighlightCompany?.(companyId);

  ui.showCompanyInspector(company, currentLinks);
  if (shouldFly) flyToCompany(companyId);
}

function selectLink(linkId, shouldFly = true) {
  const link = currentLinks.find((l) => l.id === linkId);
  if (!link) return;

  selectedLinkId = linkId;
  selectedCompanyId = null;

  buildings.setSelected?.(null);
  roads.setHighlightCompany?.(null);
  roads.setSelectedLink?.(linkId);

  ui.showRoadInspector(link);
  if (shouldFly) flyToLink(link);
}

function clearSelection() {
  selectedCompanyId = null;
  selectedLinkId = null;
  buildings.setSelected?.(null);
  roads.setHighlightCompany?.(null);
  roads.setSelectedLink?.(null);
}

// ==========================================================================
// 5. Initialize UI HUD
// ==========================================================================
const ui = initUI({
  companies: COMPANIES,
  links: currentLinks,
  scenarios: SCENARIOS,
  initialScenario: currentScenario,
  marketMeta: activeMarketMeta,
  getCompanyById,
  onMarketFilterChange: (filter) => {
    buildings.setMarketFilter?.(filter);
  },
  onCameraPreset: (preset) => {
    applyCameraPreset(preset);
  },
  onRoadVisibilityChange: (vis) => {
    roadVisibility = vis;
    roads.setVisibility?.(vis);
  },
  onBuildingLabelsToggle: (visible) => {
    buildings.setLabelsVisible?.(visible);
  },
  onSpeedLabelsToggle: (visible) => {
    roads.setLabelsVisible?.(visible);
  },
  onScenarioChange: (scenarioId) => {
    currentScenario = scenarioId;
    currentLinks = getLinksForScenario(scenarioId);
    roads.setLinksData?.(currentLinks);
    ui.setLinks(currentLinks);
  },
  onSelectCompany: (companyId) => {
    selectCompany(companyId, true);
  },
  onSelectLink: (linkId) => {
    selectLink(linkId, true);
  },
  onClearSelection: () => {
    clearSelection();
  },
});

// Expose valuation colors and live metadata for debugging/inspection if needed
window.__STOCK_CITY__ = {
  VALUATION_COLORS,
  COMPANIES,
  MARKET_META: activeMarketMeta,
  CORRELATION_META,
  getLinkCorrelation,
  getCompanyCorrelation,
  LEVERAGE_META,
  getCompanyLeverage,
  selectCompany,
  selectLink,
};

// ==========================================================================
// 6. Raycaster (Hover & Click for Buildings and Roads)
// ==========================================================================
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2(-99, -99);

let pointerDownPos = null;

function findUserDataKey(object, key) {
  let curr = object;
  while (curr) {
    if (curr.userData && curr.userData[key]) {
      return curr.userData[key];
    }
    curr = curr.parent;
  }
  return null;
}

function raycastScene(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointerNDC, camera);

  // Check buildings first (higher priority over roads beneath/near them)
  const buildingMeshes = Array.isArray(buildings.meshes) ? buildings.meshes : [];
  if (buildingMeshes.length > 0) {
    const bHits = raycaster.intersectObjects(buildingMeshes, true);
    for (const hit of bHits) {
      if (!hit.object.visible) continue;
      const companyId = findUserDataKey(hit.object, 'companyId');
      if (companyId) {
        return { type: 'company', id: companyId };
      }
    }
  }

  // Check visible roads
  const roadMeshes = Array.isArray(roads.meshes) ? roads.meshes : [];
  if (roadMeshes.length > 0 && (roadVisibility.supply || roadVisibility.demand)) {
    const rHits = raycaster.intersectObjects(roadMeshes, true);
    for (const hit of rHits) {
      if (!hit.object.visible) continue;
      const linkId = findUserDataKey(hit.object, 'linkId');
      if (linkId) {
        const link = currentLinks.find((l) => l.id === linkId);
        if (link) {
          if (link.type === 'supply' && !roadVisibility.supply) continue;
          if (link.type === 'demand' && !roadVisibility.demand) continue;
          return { type: 'link', id: linkId };
        }
      }
    }
  }

  return null;
}

renderer.domElement.addEventListener('pointermove', (e) => {
  const hit = raycastScene(e.clientX, e.clientY);

  if (hit) {
    renderer.domElement.style.cursor = 'pointer';
    if (hit.type === 'company') {
      if (hoveredTarget?.type !== 'company' || hoveredTarget?.id !== hit.id) {
        buildings.setHovered?.(hit.id);
      }
      hoveredTarget = hit;
      const comp = getCompanyById(hit.id);
      ui.showHoverTooltip('company', comp, e.clientX, e.clientY);
    } else if (hit.type === 'link') {
      if (hoveredTarget?.type === 'company') {
        buildings.setHovered?.(null);
      }
      hoveredTarget = hit;
      const link = currentLinks.find((l) => l.id === hit.id);
      ui.showHoverTooltip('link', link, e.clientX, e.clientY);
    }
  } else {
    renderer.domElement.style.cursor = 'grab';
    if (hoveredTarget) {
      if (hoveredTarget.type === 'company') {
        buildings.setHovered?.(null);
      }
      hoveredTarget = null;
      ui.hideHoverTooltip();
    }
  }
});

renderer.domElement.addEventListener('pointerleave', () => {
  if (hoveredTarget?.type === 'company') {
    buildings.setHovered?.(null);
  }
  hoveredTarget = null;
  ui.hideHoverTooltip();
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  pointerDownPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !pointerDownPos) return;
  const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  pointerDownPos = null;

  // Ignore drag gestures
  if (dist > 6) return;

  const hit = raycastScene(e.clientX, e.clientY);
  if (hit?.type === 'company') {
    selectCompany(hit.id, true);
  } else if (hit?.type === 'link') {
    selectLink(hit.id, true);
  } else {
    clearSelection();
    ui.closeInspector(false);
  }
});

// ==========================================================================
// 7. Resize Handling & Animation Loop
// ==========================================================================
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.getElapsedTime();

  // Smooth camera fly-to interpolation
  if (flyAnim) {
    flyAnim.elapsed += dt;
    const t = Math.min(1, flyAnim.elapsed / flyAnim.duration);
    // Cubic ease-out
    const ease = 1 - Math.pow(1 - t, 3);
    camera.position.lerpVectors(flyAnim.startPos, flyAnim.endPos, ease);
    controls.target.lerpVectors(flyAnim.startTarget, flyAnim.endTarget, ease);
    if (t >= 1) {
      flyAnim = null;
    }
  }

  env.update?.(dt, elapsed);
  buildings.update?.(dt, elapsed);
  roads.update?.(dt, elapsed);
  controls.update();

  renderer.render(scene, camera);
}

animate();
