import * as THREE from 'three';

const MAX_VEHICLES_PER_ROAD = 16;

// Distinct color palettes for Supply Chain (Cyan/Teal) vs Demand Chain (Violet/Purple)
const ROAD_PALETTE = {
  supply: {
    asphalt: '#061522',
    edgeHex: '#22d3ee',
    laneHex: '#06b6d4',
    chevronHex: '#67e8f9',
    emissive: new THREE.Color(0x06b6d4),
    vehicleBody: new THREE.Color(0x38bdf8),
    vehicleCabin: new THREE.Color(0xe0f2fe),
    fastAura: new THREE.Color(0x22d3ee),
    badgeTag: '供',
    badgeAccent: '#22d3ee',
  },
  demand: {
    asphalt: '#160b26',
    edgeHex: '#c084fc',
    laneHex: '#a855f7',
    chevronHex: '#e879f9',
    emissive: new THREE.Color(0xa855f7),
    vehicleBody: new THREE.Color(0xc084fc),
    vehicleCabin: new THREE.Color(0xf5d0fe),
    fastAura: new THREE.Color(0xd946ef),
    badgeTag: '需',
    badgeAccent: '#c084fc',
  },
};

const JAM_ROAD_COLOR = new THREE.Color(0xef4444);
const JAM_ROAD_AMBER = new THREE.Color(0xf97316);
const SELECT_GLOW_COLOR = new THREE.Color(0xffffff);
const DIM_COLOR = new THREE.Color(0x1e293b);

/**
 * Derive traffic status cleanly from link data (fallback to speedKmh thresholds if omitted).
 */
function resolveStatus(link) {
  if (link.status === 'jammed' || link.status === 'moderate' || link.status === 'fast') {
    return link.status;
  }
  const spd = Number(link.speedKmh) || 0;
  if (spd < 30) return 'jammed';
  if (spd >= 70) return 'fast';
  return 'moderate';
}

/**
 * Create a reusable procedural highway deck CanvasTexture with glowing edges,
 * dashed lane center, and forward-pointing chevrons (pointing toward +V / from->to).
 */
function createHighwayDeckTexture(type) {
  const palette = ROAD_PALETTE[type] || ROAD_PALETTE.supply;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Dark asphalt core
  ctx.fillStyle = palette.asphalt;
  ctx.fillRect(0, 0, 128, 256);

  // Subtle asphalt longitudinal sheen
  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.05)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.02)');
  grad.addColorStop(0.82, 'rgba(255,255,255,0.05)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 256);

  // Glowing outer highway rails
  ctx.fillStyle = palette.edgeHex;
  ctx.fillRect(0, 0, 10, 256);
  ctx.fillRect(118, 0, 10, 256);

  // Inner subtle edge glow falloff
  const leftGlow = ctx.createLinearGradient(10, 0, 28, 0);
  leftGlow.addColorStop(0, palette.laneHex);
  leftGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = leftGlow;
  ctx.fillRect(10, 0, 18, 256);

  const rightGlow = ctx.createLinearGradient(118, 0, 100, 0);
  rightGlow.addColorStop(0, palette.laneHex);
  rightGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rightGlow;
  ctx.fillRect(100, 0, 18, 256);
  ctx.globalAlpha = 1.0;

  // Dashed center line
  ctx.fillStyle = palette.laneHex;
  ctx.globalAlpha = 0.72;
  ctx.fillRect(61, 16, 6, 48);
  ctx.fillRect(61, 144, 6, 48);

  // Forward directional chevrons (pointing UP on canvas = +V = from -> to)
  ctx.strokeStyle = palette.chevronHex;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.55;

  const drawChevron = (cy) => {
    ctx.beginPath();
    ctx.moveTo(40, cy + 16);
    ctx.lineTo(64, cy - 8);
    ctx.lineTo(88, cy + 16);
    ctx.stroke();
  };
  drawChevron(96);
  drawChevron(224);
  ctx.globalAlpha = 1.0;

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Build a custom flat, horizon-leveled 3D highway ribbon BufferGeometry along a CatmullRomCurve3.
 * Includes top deck + left/right side walls for architectural solidity without twist artifacts.
 */
function createRoadRibbonGeometry(curve, segments, width = 1.32, thickness = 0.14) {
  const halfW = width * 0.5;
  const worldUp = new THREE.Vector3(0, 1, 0);
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();

  const totalLength = Math.max(curve.getLength(), 0.1);
  const tileLength = 5.5;

  // We emit 3 separate strips (top deck, left wall, right wall) so normals are crisp.
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  const ringTopL = [];
  const ringTopR = [];
  const ringBotL = [];
  const ringBotR = [];
  const ringUp = [];
  const ringRight = [];
  const ringV = [];

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPointAt(t, pt);
    curve.getTangentAt(t, tan).normalize();

    // Right vector perpendicular to tangent and worldUp (keeps deck horizontally level)
    right.crossVectors(tan, worldUp);
    if (right.lengthSq() < 1e-6) {
      right.set(1, 0, 0);
    } else {
      right.normalize();
    }
    up.crossVectors(right, tan).normalize();

    const tl = pt.clone().addScaledVector(right, -halfW);
    const tr = pt.clone().addScaledVector(right, halfW);
    const bl = tl.clone().addScaledVector(up, -thickness);
    const br = tr.clone().addScaledVector(up, -thickness);

    ringTopL.push(tl);
    ringTopR.push(tr);
    ringBotL.push(bl);
    ringBotR.push(br);
    ringUp.push(up.clone());
    ringRight.push(right.clone());
    ringV.push((t * totalLength) / tileLength);
  }

  // Helper to append a ribbon strip between two vertex chains A (u=0) and B (u=1)
  function addStrip(chainA, chainB, normalChain, uA, uB, flipWinding = false) {
    const baseIndex = positions.length / 3;
    for (let i = 0; i <= segments; i++) {
      const a = chainA[i];
      const b = chainB[i];
      const n = normalChain[i];
      const v = ringV[i];

      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
      normals.push(n.x, n.y, n.z, n.x, n.y, n.z);
      uvs.push(uA, v, uB, v);
    }
    for (let i = 0; i < segments; i++) {
      const i0 = baseIndex + i * 2;
      const i1 = i0 + 1;
      const i2 = i0 + 2;
      const i3 = i0 + 3;
      if (!flipWinding) {
        indices.push(i0, i1, i2, i1, i3, i2);
      } else {
        indices.push(i0, i2, i1, i1, i2, i3);
      }
    }
  }

  // 1. Top deck (normal = +up)
  addStrip(ringTopL, ringTopR, ringUp, 0, 1, false);

  // 2. Right side wall (normal = +right, UV mapped to glowing outer rail u=0.96..1.0)
  addStrip(ringTopR, ringBotR, ringRight, 0.96, 1.0, false);

  // 3. Left side wall (normal = -right, UV mapped to glowing outer rail u=0.0..0.04)
  const negRight = ringRight.map((r) => r.clone().negate());
  addStrip(ringBotL, ringTopL, negRight, 0.0, 0.04, false);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Draw or redraw a compact floating speed badge canvas for a road.
 */
function drawSpeedBadgeCanvas(canvas, link) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const status = resolveStatus(link);
  const speed = Math.round(Number(link.speedKmh) || 0);
  const palette = ROAD_PALETTE[link.type] || ROAD_PALETTE.supply;

  let bgColor = 'rgba(7, 12, 24, 0.88)';
  let borderColor = palette.badgeAccent;
  let textColor = '#e2e8f0';
  let textStr = `${speed} km/h`;

  if (status === 'jammed') {
    bgColor = 'rgba(38, 10, 14, 0.92)';
    borderColor = '#ef4444';
    textColor = '#fca5a5';
    textStr = `${speed} km/h 塞車`;
  } else if (status === 'fast') {
    bgColor = 'rgba(6, 22, 30, 0.90)';
    borderColor = link.type === 'supply' ? '#22d3ee' : '#c084fc';
    textColor = '#6ee7b7';
    textStr = `⚡ ${speed} km/h`;
  }

  // Rounded pill background
  const r = 20;
  const pad = 4;
  ctx.beginPath();
  ctx.moveTo(pad + r, pad);
  ctx.lineTo(w - pad - r, pad);
  ctx.quadraticCurveTo(w - pad, pad, w - pad, pad + r);
  ctx.lineTo(w - pad, h - pad - r);
  ctx.quadraticCurveTo(w - pad, h - pad, w - pad - r, h - pad);
  ctx.lineTo(pad + r, h - pad);
  ctx.quadraticCurveTo(pad, h - pad, pad, h - pad - r);
  ctx.lineTo(pad, pad + r);
  ctx.quadraticCurveTo(pad, pad, pad + r, pad);
  ctx.closePath();

  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.lineWidth = status === 'jammed' ? 3.5 : 2.5;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  // Type tag pill on left ("供" or "需")
  ctx.fillStyle = palette.badgeAccent;
  ctx.beginPath();
  ctx.arc(28, h / 2, 14, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = '700 18px "Segoe UI", "Microsoft JhengHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#060a14';
  ctx.fillText(palette.badgeTag, 28, h / 2 + 1);

  // Speed text
  ctx.font = '700 22px "Segoe UI", "Microsoft JhengHei", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;
  ctx.fillText(textStr, 50, h / 2 + 1);
}

/**
 * Build a smooth CatmullRomCurve3 between `from` and `to` companies,
 * offsetting supply vs demand in elevation and lateral arc, arching cleanly
 * across the central Pacific Strait, and nudging around intermediate buildings.
 */
function buildRoadCurve(link, fromCompany, toCompany, allCompanies, pairSlot, sameDirSlot) {
  const from = fromCompany.position;
  const to = toCompany.position;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dist = Math.max(Math.hypot(dx, dz), 1);

  const dirX = dx / dist;
  const dirZ = dz / dist;
  // Right-hand perpendicular in XZ plane
  const rightX = -dirZ;
  const rightZ = dirX;

  const isSupply = link.type === 'supply';
  const isCrossStrait = (from.x < 0 && to.x > 0) || (from.x > 0 && to.x < 0);

  // Distinct elevations for supply vs demand so roads never overlap or z-fight
  const yBase = isSupply ? 0.35 : 0.85;
  let yMid;
  if (isCrossStrait) {
    // Graceful double-deck bridge arches over the central strait
    yMid = isSupply ? 2.45 + pairSlot * 0.25 : 3.85 + pairSlot * 0.25;
  } else {
    yMid = isSupply ? 0.52 : 1.18;
  }

  // Lateral bow offset: right-hand traffic naturally separates A->B and B->A.
  // If two links share the same direction, fan them out clearly.
  const sideSign = sameDirSlot % 2 === 0 ? 1 : -1;
  const baseBow = Math.min(dist * 0.13, 6.2) + (isSupply ? 0.5 : 1.75) + sameDirSlot * 1.4;
  const bow = baseBow * sideSign;

  // Endpoint lane shift so entry/exit ramps into the same building stay cleanly separated
  const endShift = (isSupply ? 0.85 : -0.85) * sideSign;
  const trim = Math.min(2.0, dist * 0.14);

  const startX = from.x + dirX * trim + rightX * endShift;
  const startZ = from.z + dirZ * trim + rightZ * endShift;
  const endX = to.x - dirX * trim + rightX * endShift;
  const endZ = to.z - dirZ * trim + rightZ * endShift;

  // Midpoint with lateral bow
  let midX = (startX + endX) * 0.5 + rightX * bow;
  let midZ = (startZ + endZ) * 0.5 + rightZ * bow;

  // Gently nudge midpoint away from any unrelated company building footprint
  for (let i = 0; i < allCompanies.length; i++) {
    const c = allCompanies[i];
    if (c.id === link.from || c.id === link.to) continue;
    const ox = midX - c.position.x;
    const oz = midZ - c.position.z;
    const d = Math.hypot(ox, oz);
    if (d < 6.2) {
      const push = 6.5 - d;
      if (d > 0.01) {
        midX += (ox / d) * push;
        midZ += (oz / d) * push;
      } else {
        midX += rightX * push;
        midZ += rightZ * push;
      }
    }
  }

  // Quarter points for smooth S-free arched transition
  const q1X = startX + (endX - startX) * 0.25 + rightX * (bow * 0.68);
  const q1Z = startZ + (endZ - startZ) * 0.25 + rightZ * (bow * 0.68);
  const q3X = startX + (endX - startX) * 0.75 + rightX * (bow * 0.68);
  const q3Z = startZ + (endZ - startZ) * 0.75 + rightZ * (bow * 0.68);

  const yQuarter = yBase + (yMid - yBase) * 0.72;

  return new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(startX, yBase, startZ),
      new THREE.Vector3(q1X, yQuarter, q1Z),
      new THREE.Vector3(midX, yMid, midZ),
      new THREE.Vector3(q3X, yQuarter, q3Z),
      new THREE.Vector3(endX, yBase, endZ),
    ],
    false,
    'catmullrom',
    0.5
  );
}

/**
 * Compute traffic simulation parameters for a road based on its current speedKmh & status.
 */
function computeTrafficParams(curveLength, speedKmh, status) {
  const clampedSpeed = Math.max(4, Math.min(130, Number(speedKmh) || 40));

  if (status === 'jammed') {
    // High density bumper-to-bumper jam crawling slowly
    const count = Math.min(MAX_VEHICLES_PER_ROAD, Math.max(9, Math.round(curveLength / 2.5)));
    const worldSpeed = 0.45 + (clampedSpeed / 30) * 1.25;
    const gapT = Math.min(0.92 / count, 1.55 / Math.max(curveLength, 4));
    return { count, worldSpeed, gapT, isJammed: true, isFast: false };
  }

  if (status === 'fast') {
    // Rapidly flowing, cleanly spaced vehicles
    const count = Math.min(7, Math.max(3, Math.round(curveLength / 10.5)));
    const worldSpeed = 7.5 + ((Math.max(clampedSpeed, 70) - 70) / 50) * 11.5;
    const gapT = 1.0 / count;
    return { count, worldSpeed, gapT, isJammed: false, isFast: true };
  }

  // Moderate steady traffic flow
  const count = Math.min(10, Math.max(4, Math.round(curveLength / 7.5)));
  const worldSpeed = 3.0 + ((Math.max(clampedSpeed, 30) - 30) / 40) * 4.5;
  const gapT = 1.0 / count;
  return { count, worldSpeed, gapT, isJammed: false, isFast: false };
}

/**
 * Create the 3D Supply Chain & Demand Chain road network with real-time traffic
 * speed & shortage-congestion simulation.
 *
 * @param {THREE.Scene} scene
 * @param {Array<{id: string, position: {x: number, z: number}}>} companies
 * @param {Array<{id: string, from: string, to: string, type: 'supply'|'demand', label: string, speedKmh: number, status: 'jammed'|'moderate'|'fast', note: string}>} links
 */
export function createRoadNetwork(scene, companies, links) {
  const group = new THREE.Group();
  group.name = 'RoadNetworkGroup';
  scene.add(group);

  const companyMap = new Map();
  for (const c of companies) {
    companyMap.set(c.id, c);
  }

  // Shared base procedural textures (cloned per road for independent UV scroll speed)
  const baseSupplyTex = createHighwayDeckTexture('supply');
  const baseDemandTex = createHighwayDeckTexture('demand');

  const meshes = [];
  const roadRecords = [];
  const roadById = new Map();

  // Track unordered and directed pair counts to keep parallel routes cleanly separated
  const pairCounts = new Map();
  const dirCounts = new Map();

  // Visibility & selection state
  const state = {
    showSupply: true,
    showDemand: true,
    labelsVisible: true,
    highlightCompanyId: null,
    selectedLinkId: null,
  };

  for (let idx = 0; idx < links.length; idx++) {
    const link = links[idx];
    const fromCompany = companyMap.get(link.from);
    const toCompany = companyMap.get(link.to);
    if (!fromCompany || !toCompany) continue;

    const pairKey = [link.from, link.to].sort().join('::');
    const dirKey = `${link.from}->${link.to}`;
    const pairSlot = pairCounts.get(pairKey) || 0;
    const sameDirSlot = dirCounts.get(dirKey) || 0;
    pairCounts.set(pairKey, pairSlot + 1);
    dirCounts.set(dirKey, sameDirSlot + 1);

    const curve = buildRoadCurve(link, fromCompany, toCompany, companies, pairSlot, sameDirSlot);
    const curveLength = curve.getLength();
    const segments = Math.max(28, Math.min(72, Math.round(curveLength * 1.15)));
    const geometry = createRoadRibbonGeometry(curve, segments, 1.32, 0.14);

    const isSupply = link.type === 'supply';
    const palette = ROAD_PALETTE[isSupply ? 'supply' : 'demand'];

    const deckTex = (isSupply ? baseSupplyTex : baseDemandTex).clone();
    deckTex.needsUpdate = true;

    const material = new THREE.MeshStandardMaterial({
      map: deckTex,
      color: 0xffffff,
      emissive: palette.emissive.clone(),
      emissiveMap: deckTex,
      emissiveIntensity: 0.75,
      roughness: 0.42,
      metalness: 0.25,
      transparent: true,
      opacity: 0.94,
    });

    const roadMesh = new THREE.Mesh(geometry, material);
    roadMesh.userData.linkId = link.id;
    roadMesh.userData.linkType = link.type;
    roadMesh.receiveShadow = true;
    group.add(roadMesh);
    meshes.push(roadMesh);

    // Floating compact speed badge sprite at road midpoint
    const badgeCanvas = document.createElement('canvas');
    badgeCanvas.width = 256;
    badgeCanvas.height = 64;
    drawSpeedBadgeCanvas(badgeCanvas, link);

    const badgeTex = new THREE.CanvasTexture(badgeCanvas);
    badgeTex.colorSpace = THREE.SRGBColorSpace;
    const badgeMat = new THREE.SpriteMaterial({
      map: badgeTex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      opacity: 0.95,
    });
    const badgeSprite = new THREE.Sprite(badgeMat);
    const midPt = curve.getPointAt(0.5);
    badgeSprite.position.set(midPt.x, midPt.y + 1.65, midPt.z);
    badgeSprite.scale.set(6.4, 1.6, 1);
    badgeSprite.renderOrder = 10;
    group.add(badgeSprite);

    const status = resolveStatus(link);
    const traffic = computeTrafficParams(curveLength, link.speedKmh, status);

    const record = {
      id: link.id,
      from: link.from,
      to: link.to,
      type: isSupply ? 'supply' : 'demand',
      data: { ...link, status },
      curve,
      curveLength,
      mesh: roadMesh,
      material,
      deckTex,
      badgeCanvas,
      badgeTex,
      badgeSprite,
      badgeMat,
      palette,
      traffic,
      headT: (idx * 0.173) % 1.0, // deterministic starting phase
      phase: idx * 1.37,
      slotOffset: roadRecords.length * MAX_VEHICLES_PER_ROAD,
    };

    roadRecords.push(record);
    roadById.set(link.id, record);
  }

  // --- Instanced 3D Miniature Vehicles Pool ---
  const totalSlots = Math.max(1, roadRecords.length * MAX_VEHICLES_PER_ROAD);

  const chassisGeo = new THREE.BoxGeometry(0.46, 0.20, 0.96);
  const chassisMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.28,
    metalness: 0.55,
    emissive: 0x1e293b,
    emissiveIntensity: 0.45,
  });
  const chassisInst = new THREE.InstancedMesh(chassisGeo, chassisMat, totalSlots);
  chassisInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  chassisInst.frustumCulled = false;

  const cabinGeo = new THREE.BoxGeometry(0.36, 0.14, 0.44);
  const cabinMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const cabinInst = new THREE.InstancedMesh(cabinGeo, cabinMat, totalSlots);
  cabinInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  cabinInst.frustumCulled = false;

  const headlightGeo = new THREE.BoxGeometry(0.40, 0.09, 0.10);
  const headlightMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: false,
  });
  const headlightInst = new THREE.InstancedMesh(headlightGeo, headlightMat, totalSlots);
  headlightInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  headlightInst.frustumCulled = false;

  const brakelightGeo = new THREE.BoxGeometry(0.44, 0.11, 0.12);
  const brakelightMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: false,
  });
  const brakelightInst = new THREE.InstancedMesh(brakelightGeo, brakelightMat, totalSlots);
  brakelightInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  brakelightInst.frustumCulled = false;

  // Underglow / speed streak (for fast vehicles) or red brake glow halo (for jammed vehicles)
  const auraGeo = new THREE.BoxGeometry(0.62, 0.06, 1.55);
  const auraMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const auraInst = new THREE.InstancedMesh(auraGeo, auraMat, totalSlots);
  auraInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  auraInst.frustumCulled = false;

  group.add(chassisInst, cabinInst, headlightInst, brakelightInst, auraInst);

  // Initialize all instance colors & zero matrices so unused slots stay hidden
  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const initColor = new THREE.Color(0xffffff);
  for (let i = 0; i < totalSlots; i++) {
    chassisInst.setMatrixAt(i, zeroMatrix);
    cabinInst.setMatrixAt(i, zeroMatrix);
    headlightInst.setMatrixAt(i, zeroMatrix);
    brakelightInst.setMatrixAt(i, zeroMatrix);
    auraInst.setMatrixAt(i, zeroMatrix);

    chassisInst.setColorAt(i, initColor);
    cabinInst.setColorAt(i, initColor);
    headlightInst.setColorAt(i, initColor);
    brakelightInst.setColorAt(i, initColor);
    auraInst.setColorAt(i, initColor);
  }

  // Reusable scratch math objects for zero-GC update loop
  const worldUp = new THREE.Vector3(0, 1, 0);
  const tmpPt = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();
  const tmpX = new THREE.Vector3();
  const tmpY = new THREE.Vector3();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const tmpRotMat = new THREE.Matrix4();
  const tmpQuat = new THREE.Quaternion();
  const tmpMat = new THREE.Matrix4();
  const tmpColor = new THREE.Color();
  const tmpHeadColor = new THREE.Color();
  const tmpBrakeColor = new THREE.Color();
  const tmpAuraColor = new THREE.Color();

  function isRoadTypeVisible(rec) {
    return rec.type === 'supply' ? state.showSupply : state.showDemand;
  }

  function getRoadEmphasis(rec) {
    // Returns 'selected' | 'highlighted' | 'normal' | 'dimmed'
    if (state.selectedLinkId && rec.id === state.selectedLinkId) {
      return 'selected';
    }
    if (state.highlightCompanyId) {
      if (rec.from === state.highlightCompanyId || rec.to === state.highlightCompanyId) {
        return 'highlighted';
      }
      return 'dimmed';
    }
    if (state.selectedLinkId) {
      return 'dimmed';
    }
    return 'normal';
  }

  function refreshRoadAppearance() {
    for (let i = 0; i < roadRecords.length; i++) {
      const rec = roadRecords[i];
      const visible = isRoadTypeVisible(rec);
      const emphasis = getRoadEmphasis(rec);

      rec.mesh.visible = visible;
      rec.badgeSprite.visible = visible && state.labelsVisible && emphasis !== 'dimmed';

      if (emphasis === 'selected') {
        rec.material.opacity = 1.0;
        rec.badgeMat.opacity = 1.0;
        rec.badgeSprite.scale.set(7.6, 1.9, 1);
      } else if (emphasis === 'highlighted') {
        rec.material.opacity = 1.0;
        rec.badgeMat.opacity = 1.0;
        rec.badgeSprite.scale.set(7.0, 1.75, 1);
      } else if (emphasis === 'dimmed') {
        rec.material.opacity = 0.16;
        rec.badgeMat.opacity = 0.25;
        rec.badgeSprite.scale.set(6.4, 1.6, 1);
      } else {
        rec.material.opacity = 0.94;
        rec.badgeMat.opacity = 0.94;
        rec.badgeSprite.scale.set(6.4, 1.6, 1);
      }
    }
  }

  function setLinksData(updatedLinks) {
    if (!Array.isArray(updatedLinks)) return;
    for (let i = 0; i < updatedLinks.length; i++) {
      const upd = updatedLinks[i];
      const rec = roadById.get(upd.id);
      if (!rec) continue;

      const nextStatus = resolveStatus(upd);
      rec.data = {
        ...rec.data,
        ...upd,
        status: nextStatus,
      };
      rec.traffic = computeTrafficParams(rec.curveLength, rec.data.speedKmh, nextStatus);

      // Redraw floating speed badge
      drawSpeedBadgeCanvas(rec.badgeCanvas, rec.data);
      rec.badgeTex.needsUpdate = true;
    }
    refreshRoadAppearance();
  }

  function setVisibility(vis) {
    if (vis && typeof vis.supply === 'boolean') {
      state.showSupply = vis.supply;
    }
    if (vis && typeof vis.demand === 'boolean') {
      state.showDemand = vis.demand;
    }
    refreshRoadAppearance();
  }

  function setHighlightCompany(companyId) {
    state.highlightCompanyId = companyId || null;
    refreshRoadAppearance();
  }

  function setSelectedLink(linkId) {
    state.selectedLinkId = linkId || null;
    refreshRoadAppearance();
  }

  function setLabelsVisible(bool) {
    state.labelsVisible = Boolean(bool);
    refreshRoadAppearance();
  }

  function update(dt, elapsed) {
    const safeDt = Math.min(Math.max(dt || 0, 0), 0.1);
    const tNow = elapsed || 0;

    for (let r = 0; r < roadRecords.length; r++) {
      const rec = roadRecords[r];
      const visible = isRoadTypeVisible(rec);
      const emphasis = getRoadEmphasis(rec);
      const isDimmed = emphasis === 'dimmed';
      const isSelected = emphasis === 'selected';
      const isHighlighted = emphasis === 'highlighted';
      const { count, worldSpeed, gapT, isJammed, isFast } = rec.traffic;

      // 1. Update road highway deck emissive tint & directional UV scroll
      if (visible) {
        // Scroll road chevrons forward (from -> to) proportional to traffic speed
        const scrollRate = isJammed ? 0.12 : worldSpeed * 0.14;
        rec.deckTex.offset.y = (rec.deckTex.offset.y - scrollRate * safeDt) % 1.0;

        if (isJammed) {
          // Subtle pulsing red/orange congestion glow on jammed roads
          const pulse = 0.5 + 0.5 * Math.sin(tNow * 4.2 + rec.phase);
          tmpColor.copy(JAM_ROAD_COLOR).lerp(JAM_ROAD_AMBER, pulse * 0.45);
          rec.material.emissive.copy(rec.palette.emissive).lerp(tmpColor, 0.72);
          rec.material.emissiveIntensity = isDimmed
            ? 0.25
            : isSelected
              ? 1.55 + pulse * 0.35
              : isHighlighted
                ? 1.25 + pulse * 0.3
                : 0.95 + pulse * 0.35;
        } else if (isSelected) {
          const pulse = 0.5 + 0.5 * Math.sin(tNow * 5.0);
          rec.material.emissive.copy(rec.palette.emissive).lerp(SELECT_GLOW_COLOR, 0.35 + pulse * 0.2);
          rec.material.emissiveIntensity = 1.45 + pulse * 0.35;
        } else if (isHighlighted) {
          rec.material.emissive.copy(rec.palette.emissive);
          rec.material.emissiveIntensity = 1.25;
        } else if (isDimmed) {
          rec.material.emissive.copy(rec.palette.emissive);
          rec.material.emissiveIntensity = 0.22;
        } else {
          rec.material.emissive.copy(rec.palette.emissive);
          rec.material.emissiveIntensity = isFast ? 0.98 : 0.72;
        }
      }

      // 2. Advance traffic flow along curve
      let effectiveSpeed = worldSpeed;
      if (isJammed) {
        // Realistic stop-and-go congestion creep wave
        const wave = 0.5 + 0.5 * Math.sin(tNow * 1.9 + rec.phase);
        effectiveSpeed *= 0.2 + 0.8 * wave * wave;
      }
      rec.headT = (rec.headT + (effectiveSpeed * safeDt) / Math.max(rec.curveLength, 1)) % 1.0;

      // 3. Update vehicle instances for this road
      for (let v = 0; v < MAX_VEHICLES_PER_ROAD; v++) {
        const slot = rec.slotOffset + v;

        if (!visible || v >= count) {
          chassisInst.setMatrixAt(slot, zeroMatrix);
          cabinInst.setMatrixAt(slot, zeroMatrix);
          headlightInst.setMatrixAt(slot, zeroMatrix);
          brakelightInst.setMatrixAt(slot, zeroMatrix);
          auraInst.setMatrixAt(slot, zeroMatrix);
          continue;
        }

        // Compute parameter t along curve [0..1]
        let t;
        if (isJammed) {
          // Cluster vehicles tightly bumper-to-bumper in a moving congested queue
          t = (rec.headT - v * gapT) % 1.0;
          if (t < 0) t += 1.0;
        } else {
          t = (rec.headT + v * gapT) % 1.0;
        }

        // Keep vehicles slightly clear of extreme endpoints
        const u = 0.03 + t * 0.94;
        rec.curve.getPointAt(u, tmpPt);
        rec.curve.getTangentAt(u, tmpTan).normalize();

        // Right-handed orthonormal vehicle frame: +Z = forward (tangent), +Y = up, +X = left
        tmpX.crossVectors(worldUp, tmpTan);
        if (tmpX.lengthSq() < 1e-6) {
          tmpX.set(1, 0, 0);
        } else {
          tmpX.normalize();
        }
        tmpY.crossVectors(tmpTan, tmpX).normalize();
        tmpRotMat.makeBasis(tmpX, tmpY, tmpTan);
        tmpQuat.setFromRotationMatrix(tmpRotMat);

        // Slight alternating lane micro-offset during jams for organic bumper-to-bumper look
        const laneShift = isJammed ? ((v % 2 === 0 ? 1 : -1) * 0.22) : 0.0;
        const vehScale = isDimmed ? 0.65 : isSelected || isHighlighted ? 1.12 : 1.0;

        // Base center of chassis sitting cleanly atop road deck
        tmpPos
          .copy(tmpPt)
          .addScaledVector(tmpX, laneShift)
          .addScaledVector(tmpY, 0.14 * vehScale);

        // Chassis matrix
        tmpScale.set(vehScale, vehScale, vehScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        chassisInst.setMatrixAt(slot, tmpMat);

        // Cabin matrix (slightly above and rear of chassis center)
        tmpPos
          .copy(tmpPt)
          .addScaledVector(tmpX, laneShift)
          .addScaledVector(tmpY, 0.29 * vehScale)
          .addScaledVector(tmpTan, -0.06 * vehScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        cabinInst.setMatrixAt(slot, tmpMat);

        // Headlights matrix (front of vehicle, +Z)
        tmpPos
          .copy(tmpPt)
          .addScaledVector(tmpX, laneShift)
          .addScaledVector(tmpY, 0.15 * vehScale)
          .addScaledVector(tmpTan, 0.49 * vehScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        headlightInst.setMatrixAt(slot, tmpMat);

        // Brake lights matrix (rear of vehicle, -Z) — enlarged & pulsing bright red when jammed
        const brakePulse = 0.5 + 0.5 * Math.sin(tNow * 6.8 + v * 0.55 + rec.phase);
        const brakeScaleX = isJammed ? vehScale * (1.28 + brakePulse * 0.22) : vehScale * 0.85;
        const brakeScaleY = isJammed ? vehScale * (1.35 + brakePulse * 0.25) : vehScale * 0.75;
        const brakeScaleZ = isJammed ? vehScale * 1.5 : vehScale * 0.7;
        tmpPos
          .copy(tmpPt)
          .addScaledVector(tmpX, laneShift)
          .addScaledVector(tmpY, 0.16 * vehScale)
          .addScaledVector(tmpTan, -0.50 * vehScale);
        tmpScale.set(brakeScaleX, brakeScaleY, brakeScaleZ);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        brakelightInst.setMatrixAt(slot, tmpMat);

        // Aura / speed streak (fast) or red brake glow halo (jammed)
        if ((isFast || isJammed) && !isDimmed) {
          tmpPos
            .copy(tmpPt)
            .addScaledVector(tmpX, laneShift)
            .addScaledVector(tmpY, 0.06 * vehScale)
            .addScaledVector(tmpTan, isFast ? -0.35 * vehScale : -0.45 * vehScale);
          if (isFast) {
            tmpScale.set(vehScale * 1.05, vehScale, vehScale * 1.35);
          } else {
            // Jammed pulsing red tail halo
            const haloS = 0.95 + brakePulse * 0.45;
            tmpScale.set(vehScale * 1.15 * haloS, vehScale * 1.2, vehScale * 0.65 * haloS);
          }
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          auraInst.setMatrixAt(slot, tmpMat);
        } else {
          auraInst.setMatrixAt(slot, zeroMatrix);
        }

        // Per-instance colors
        if (isDimmed) {
          chassisInst.setColorAt(slot, DIM_COLOR);
          cabinInst.setColorAt(slot, DIM_COLOR);
          tmpHeadColor.setRGB(0.25, 0.3, 0.35);
          tmpBrakeColor.setRGB(0.25, 0.08, 0.08);
          headlightInst.setColorAt(slot, tmpHeadColor);
          brakelightInst.setColorAt(slot, tmpBrakeColor);
        } else {
          if (isJammed) {
            // Warm amber/red-tinted congested vehicles
            tmpColor.copy(rec.palette.vehicleBody).lerp(JAM_ROAD_AMBER, 0.55);
            chassisInst.setColorAt(slot, tmpColor);
            cabinInst.setColorAt(slot, rec.palette.vehicleCabin);
            tmpHeadColor.setRGB(0.9, 0.85, 0.72);
            // Blazing pulsing red brake lights
            tmpBrakeColor.setRGB(1.0, 0.08 + brakePulse * 0.22, 0.04);
            tmpAuraColor.setRGB(1.0, 0.12 + brakePulse * 0.18, 0.05);
            headlightInst.setColorAt(slot, tmpHeadColor);
            brakelightInst.setColorAt(slot, tmpBrakeColor);
            auraInst.setColorAt(slot, tmpAuraColor);
          } else if (isFast) {
            // Bright sleek high-speed vehicles with crisp white-cyan/violet speed aura
            tmpColor.copy(rec.palette.vehicleBody).lerp(SELECT_GLOW_COLOR, 0.28);
            chassisInst.setColorAt(slot, tmpColor);
            cabinInst.setColorAt(slot, SELECT_GLOW_COLOR);
            tmpHeadColor.setRGB(0.92, 0.98, 1.0);
            tmpBrakeColor.setRGB(0.45, 0.08, 0.1);
            tmpAuraColor.copy(rec.palette.fastAura).lerp(SELECT_GLOW_COLOR, 0.35);
            headlightInst.setColorAt(slot, tmpHeadColor);
            brakelightInst.setColorAt(slot, tmpBrakeColor);
            auraInst.setColorAt(slot, tmpAuraColor);
          } else {
            // Moderate steady flow
            chassisInst.setColorAt(slot, rec.palette.vehicleBody);
            cabinInst.setColorAt(slot, rec.palette.vehicleCabin);
            tmpHeadColor.setRGB(0.88, 0.94, 1.0);
            tmpBrakeColor.setRGB(0.75, 0.12, 0.12);
            headlightInst.setColorAt(slot, tmpHeadColor);
            brakelightInst.setColorAt(slot, tmpBrakeColor);
          }
        }
      }
    }

    chassisInst.instanceMatrix.needsUpdate = true;
    cabinInst.instanceMatrix.needsUpdate = true;
    headlightInst.instanceMatrix.needsUpdate = true;
    brakelightInst.instanceMatrix.needsUpdate = true;
    auraInst.instanceMatrix.needsUpdate = true;

    if (chassisInst.instanceColor) chassisInst.instanceColor.needsUpdate = true;
    if (cabinInst.instanceColor) cabinInst.instanceColor.needsUpdate = true;
    if (headlightInst.instanceColor) headlightInst.instanceColor.needsUpdate = true;
    if (brakelightInst.instanceColor) brakelightInst.instanceColor.needsUpdate = true;
    if (auraInst.instanceColor) auraInst.instanceColor.needsUpdate = true;
  }

  // Initial appearance & initial frame placement so vehicles are visible immediately on frame 0
  refreshRoadAppearance();
  update(0, 0);

  return {
    group,
    meshes,
    setLinksData,
    setVisibility,
    setHighlightCompany,
    setSelectedLink,
    setLabelsVisible,
    update,
  };
}
