import * as THREE from 'three';

const VALUATION_PALETTE = {
  expensive: {
    hex: '#ef4444',
    color: 0xef4444,
    dark: 0x3b1218,
    emissive: 0xdc2626,
    windowBright: '#ff8a8a',
    windowMid: '#ef4444',
    windowSoft: '#991b1b',
  },
  fair: {
    hex: '#eab308',
    color: 0xeab308,
    dark: 0x362a0d,
    emissive: 0xca8a04,
    windowBright: '#fef08a',
    windowMid: '#facc15',
    windowSoft: '#854d0e',
  },
  cheap: {
    hex: '#22c55e',
    color: 0x22c55e,
    dark: 0x0e2f1d,
    emissive: 0x16a34a,
    windowBright: '#86efac',
    windowMid: '#22c55e',
    windowSoft: '#166534',
  },
};

const BUY_FLAG_COLOR = 0x2563eb;
const BUY_FLAG_ACCENT = 0x38bdf8;

/**
 * Deterministic PRNG so building window patterns are consistent across reloads.
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Create a crisp procedural canvas grid texture for the financial district ground.
 */
function createDistrictGridTexture(accentHex) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0a1120';
  ctx.fillRect(0, 0, size, size);

  // Subtle sub-grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  const step = 32;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Primary block grid
  ctx.strokeStyle = accentHex;
  ctx.globalAlpha = 0.22;
  ctx.lineWidth = 2;
  const major = 128;
  for (let i = 0; i <= size; i += major) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Subtle corner intersections
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = accentHex;
  for (let x = 0; x <= size; x += major) {
    for (let y = 0; y <= size; y += major) {
      ctx.fillRect(x - 2, y - 2, 4, 4);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 6);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Create a glowing procedural water texture for the Pacific Ocean / Strait channel.
 */
function createWaterTexture() {
  const width = 256;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, '#07223d');
  grad.addColorStop(0.2, '#092d52');
  grad.addColorStop(0.5, '#0b3866');
  grad.addColorStop(0.8, '#092d52');
  grad.addColorStop(1, '#07223d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const rand = mulberry32(90210);

  // Soft horizontal & diagonal wave ripples
  for (let i = 0; i < 160; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const w = 18 + rand() * 58;
    const h = 1.5 + rand() * 3;
    const alpha = 0.06 + rand() * 0.14;
    ctx.fillStyle = `rgba(56, 189, 248, ${alpha.toFixed(3)})`;
    ctx.fillRect(x - w * 0.5, y, w, h);
  }

  // Subtle vertical current streaks
  for (let i = 0; i < 28; i++) {
    const x = 16 + rand() * (width - 32);
    const y = rand() * height;
    const len = 30 + rand() * 90;
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.12)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 5);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Create a crisp canvas-textured ground plaque for a market district.
 */
function createDistrictPlaque(titleZh, titleEn, accentHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Background rounded plate
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const pad = 16;
  const r = 24;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;

  ctx.beginPath();
  ctx.roundRect(pad, pad, w, h, r);
  ctx.fillStyle = 'rgba(8, 15, 30, 0.9)';
  ctx.fill();

  ctx.lineWidth = 5;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  // Top & bottom accent bars
  ctx.fillStyle = accentHex;
  ctx.fillRect(pad + 44, pad + 18, w - 88, 4);
  ctx.fillRect(pad + 44, pad + h - 22, w - 88, 4);

  // Chinese title
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 72px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleZh, canvas.width / 2, canvas.height * 0.43);

  // English subtitle
  ctx.fillStyle = accentHex;
  ctx.font = '600 34px "Segoe UI", Inter, system-ui, sans-serif';
  ctx.fillText(titleEn, canvas.width / 2, canvas.height * 0.74);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;

  const geo = new THREE.PlaneGeometry(34, 8.5);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/**
 * Create a subtle strait label laid over the Pacific channel.
 */
function createStraitWatermark() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(125, 211, 252, 0.48)';
  ctx.font = '700 46px "Microsoft JhengHei", "PingFang TC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('太平洋科技供應海峽  •  PACIFIC SUPPLY CHANNEL', canvas.width / 2, canvas.height / 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;

  const geo = new THREE.PlaneGeometry(54, 13.5);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.rotation.z = Math.PI / 2;
  return mesh;
}

/**
 * Create the dark-mode sleek financial metropolis environment, Pacific channel,
 * district plaques, lighting rig, and ambient atmospheric elements.
 */
export function createCityEnvironment(scene) {
  const envGroup = new THREE.Group();
  envGroup.name = 'CityEnvironment';

  // Midnight navy sky & smooth horizon fog
  scene.background = new THREE.Color(0x070b14);
  scene.fog = new THREE.Fog(0x070b14, 175, 420);

  // --- Lighting Rig ---
  const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x0b1120, 0.92);
  hemiLight.position.set(0, 140, 0);
  envGroup.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xf1f5f9, 1.55);
  dirLight.position.set(80, 138, 90);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.width = 2048;
  dirLight.shadow.mapSize.height = 2048;
  dirLight.shadow.camera.near = 10;
  dirLight.shadow.camera.far = 360;
  dirLight.shadow.camera.left = -140;
  dirLight.shadow.camera.right = 130;
  dirLight.shadow.camera.top = 95;
  dirLight.shadow.camera.bottom = -95;
  dirLight.shadow.bias = -0.0004;
  dirLight.shadow.normalBias = 0.04;
  envGroup.add(dirLight);

  // Cool architectural rim light from opposite side
  const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.58);
  rimLight.position.set(-96, 68, -86);
  envGroup.add(rimLight);

  // Subtle accent lights so red/yellow/green facades & blue flags pop
  const straitGlowLight = new THREE.PointLight(0x0ea5e9, 32, 155, 1.5);
  straitGlowLight.position.set(0, 18, 0);
  envGroup.add(straitGlowLight);

  const usAccentLight = new THREE.PointLight(0x60a5fa, 24, 175, 1.5);
  usAccentLight.position.set(-70, 52, 8);
  envGroup.add(usAccentLight);

  const twAccentLight = new THREE.PointLight(0x34d399, 24, 170, 1.5);
  twAccentLight.position.set(63, 52, 8);
  envGroup.add(twAccentLight);

  // --- Base Horizon Ground ---
  const baseFloorGeo = new THREE.PlaneGeometry(760, 760);
  const baseFloorMat = new THREE.MeshStandardMaterial({
    color: 0x060a13,
    roughness: 0.92,
    metalness: 0.15,
  });
  const baseFloor = new THREE.Mesh(baseFloorGeo, baseFloorMat);
  baseFloor.rotation.x = -Math.PI / 2;
  baseFloor.position.y = -0.65;
  baseFloor.receiveShadow = true;
  envGroup.add(baseFloor);

  // --- US Market District Platform (x from -12 to -128, width = 116, z from -76 to +76) ---
  const usGridTex = createDistrictGridTexture('#38bdf8');
  usGridTex.repeat.set(5, 7);
  const usPlatformGeo = new THREE.BoxGeometry(116, 0.65, 152);
  const usPlatformMat = new THREE.MeshStandardMaterial({
    map: usGridTex,
    color: 0xdbeafe,
    roughness: 0.72,
    metalness: 0.28,
  });
  const usPlatform = new THREE.Mesh(usPlatformGeo, usPlatformMat);
  usPlatform.position.set(-70, -0.325, 0);
  usPlatform.receiveShadow = true;
  envGroup.add(usPlatform);

  // --- TW Market District Platform (x from +12 to +114, width = 102, z from -76 to +76) ---
  const twGridTex = createDistrictGridTexture('#34d399');
  twGridTex.repeat.set(4.5, 7);
  const twPlatformGeo = new THREE.BoxGeometry(102, 0.65, 152);
  const twPlatformMat = new THREE.MeshStandardMaterial({
    map: twGridTex,
    color: 0xd1fae5,
    roughness: 0.72,
    metalness: 0.28,
  });
  const twPlatform = new THREE.Mesh(twPlatformGeo, twPlatformMat);
  twPlatform.position.set(63, -0.325, 0);
  twPlatform.receiveShadow = true;
  envGroup.add(twPlatform);

  // --- Glowing Seawall Edge Strips along x = -12 and x = +12 ---
  const edgeStripGeo = new THREE.BoxGeometry(0.45, 0.14, 152.2);
  const usEdgeMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 1.1,
    roughness: 0.25,
    metalness: 0.6,
  });
  const usEdge = new THREE.Mesh(edgeStripGeo, usEdgeMat);
  usEdge.position.set(-12.15, 0.04, 0);
  envGroup.add(usEdge);

  const twEdgeMat = new THREE.MeshStandardMaterial({
    color: 0x34d399,
    emissive: 0x059669,
    emissiveIntensity: 1.1,
    roughness: 0.25,
    metalness: 0.6,
  });
  const twEdge = new THREE.Mesh(edgeStripGeo, twEdgeMat);
  twEdge.position.set(12.15, 0.04, 0);
  envGroup.add(twEdge);

  // --- Pacific Ocean / Strait Channel (x = -12 to +12) ---
  const waterTex = createWaterTexture();
  waterTex.repeat.set(1, 6.5);
  const waterGeo = new THREE.PlaneGeometry(24, 360, 12, 60);
  const waterMat = new THREE.MeshStandardMaterial({
    map: waterTex,
    color: 0x0ea5e9,
    emissive: 0x082f49,
    emissiveIntensity: 0.85,
    roughness: 0.22,
    metalness: 0.65,
    transparent: true,
    opacity: 0.94,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, -0.22, 0);
  waterMesh.receiveShadow = true;
  envGroup.add(waterMesh);

  // Subtle glowing center navigation line in the channel
  const channelLineGeo = new THREE.PlaneGeometry(0.28, 290);
  const channelLineMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const channelLine = new THREE.Mesh(channelLineGeo, channelLineMat);
  channelLine.rotation.x = -Math.PI / 2;
  channelLine.position.set(0, -0.18, 0);
  envGroup.add(channelLine);

  // Strait watermark
  const straitWatermark = createStraitWatermark();
  straitWatermark.position.set(0, -0.15, 0);
  envGroup.add(straitWatermark);

  // --- Crisp Ground District Plaques ---
  const usPlaque = createDistrictPlaque('美股金融科技區', 'US MARKET DISTRICT', '#38bdf8');
  usPlaque.position.set(-70, 0.05, 71.0);
  envGroup.add(usPlaque);

  const twPlaque = createDistrictPlaque('台股科技供應園區', 'TW MARKET DISTRICT', '#34d399');
  twPlaque.position.set(63, 0.05, 71.0);
  envGroup.add(twPlaque);

  // --- Subtle Ambient Starfield / High-Altitude Financial Data Dust ---
  const starCount = 300;
  const starPositions = new Float32Array(starCount * 3);
  const rand = mulberry32(4242);
  for (let i = 0; i < starCount; i++) {
    const angle = rand() * Math.PI * 2;
    const radius = 155 + rand() * 175;
    starPositions[i * 3] = Math.cos(angle) * radius;
    starPositions[i * 3 + 1] = 32 + rand() * 105;
    starPositions[i * 3 + 2] = Math.sin(angle) * radius;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  const starMat = new THREE.PointsMaterial({
    color: 0x93c5fd,
    size: 0.75,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const stars = new THREE.Points(starGeo, starMat);
  envGroup.add(stars);

  scene.add(envGroup);

  return {
    update(dt, elapsed) {
      // Smooth Pacific water shimmer & drift
      waterTex.offset.y = (elapsed * 0.045) % 1;
      waterTex.offset.x = Math.sin(elapsed * 0.35) * 0.03;
      waterMat.emissiveIntensity = 0.78 + Math.sin(elapsed * 1.4) * 0.14;

      // Subtle seawall & channel pulse
      const pulse = 0.95 + Math.sin(elapsed * 1.8) * 0.22;
      usEdgeMat.emissiveIntensity = pulse;
      twEdgeMat.emissiveIntensity = pulse;
      channelLineMat.opacity = 0.16 + Math.sin(elapsed * 1.2) * 0.08;

      // Very gentle atmospheric rotation
      stars.rotation.y = elapsed * 0.004;
    },
  };
}

// --- Procedural Texture Caches for Buildings ---

const windowTextureCache = new Map();

/**
 * Generate a sleek architectural skyscraper facade texture with glowing windows
 * tinted by the valuation color.
 */
function getWindowTextures(valuationKey, variantIndex) {
  const cacheKey = `${valuationKey}_${variantIndex}`;
  if (windowTextureCache.has(cacheKey)) {
    return windowTextureCache.get(cacheKey);
  }

  const palette = VALUATION_PALETTE[valuationKey] || VALUATION_PALETTE.fair;
  const width = 256;
  const height = 512;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = width;
  albedoCanvas.height = height;
  const aCtx = albedoCanvas.getContext('2d');

  const emissiveCanvas = document.createElement('canvas');
  emissiveCanvas.width = width;
  emissiveCanvas.height = height;
  const eCtx = emissiveCanvas.getContext('2d');

  // Dark glass/steel curtain wall background
  aCtx.fillStyle = '#0f172a';
  aCtx.fillRect(0, 0, width, height);

  // Subtle valuation tint wash on the glass facade
  aCtx.fillStyle = palette.hex;
  aCtx.globalAlpha = 0.16;
  aCtx.fillRect(0, 0, width, height);
  aCtx.globalAlpha = 1.0;

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, width, height);

  const rand = mulberry32(hashString(cacheKey) + 1337);
  const cols = 8;
  const rows = 20;
  const padX = 12;
  const padY = 12;
  const cellW = (width - padX * 2) / cols;
  const cellH = (height - padY * 2) / rows;
  const winW = cellW * 0.64;
  const winH = cellH * 0.56;

  // Vertical architectural mullions
  aCtx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  for (let c = 0; c <= cols; c++) {
    const mx = padX + c * cellW - 1.5;
    aCtx.fillRect(mx, 0, 3, height);
  }

  for (let r = 0; r < rows; r++) {
    // Occasional dark mechanical floor band
    const isMechFloor = r === Math.floor(rows * 0.45) || r === rows - 1;
    const rowLitProb = isMechFloor ? 0.12 : 0.68;

    for (let c = 0; c < cols; c++) {
      const wx = padX + c * cellW + (cellW - winW) * 0.5;
      const wy = padY + r * cellH + (cellH - winH) * 0.5;

      const roll = rand();
      if (roll < rowLitProb) {
        const tier = rand();
        let fill = palette.windowMid;
        let eFill = palette.windowMid;
        if (tier > 0.72) {
          fill = palette.windowBright;
          eFill = palette.windowBright;
        } else if (tier < 0.25) {
          fill = palette.windowSoft;
          eFill = palette.windowSoft;
        }

        aCtx.fillStyle = fill;
        aCtx.fillRect(wx, wy, winW, winH);

        eCtx.fillStyle = eFill;
        eCtx.fillRect(wx, wy, winW, winH);
      } else {
        // Dark reflective unlit window
        aCtx.fillStyle = '#182338';
        aCtx.fillRect(wx, wy, winW, winH);
      }
    }
  }

  // Subtle horizontal floor spandrel lines
  aCtx.fillStyle = 'rgba(2, 6, 23, 0.55)';
  for (let r = 0; r <= rows; r++) {
    const sy = padY + r * cellH - 2;
    aCtx.fillRect(0, sy, width, 3);
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;

  const emissiveMap = new THREE.CanvasTexture(emissiveCanvas);
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.anisotropy = 4;
  emissiveMap.colorSpace = THREE.SRGBColorSpace;

  const result = { map, emissiveMap };
  windowTextureCache.set(cacheKey, result);
  return result;
}

let sharedBlueFlagTexture = null;

/**
 * Create a vivid Blue Flag texture with luminous cyan trim, white star, and BUY emblem.
 */
function getBlueFlagTexture() {
  if (sharedBlueFlagTexture) return sharedBlueFlagTexture;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 288;
  const ctx = canvas.getContext('2d');

  // Rich electric blue gradient
  const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  grad.addColorStop(0, '#1d4ed8');
  grad.addColorStop(0.5, '#2563eb');
  grad.addColorStop(1, '#38bdf8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Luminous trim border
  ctx.strokeStyle = '#bae6fd';
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, canvas.width - 14, canvas.height - 14);

  // Subtle diagonal sheen
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(220, 0);
  ctx.lineTo(120, canvas.height);
  ctx.lineTo(0, canvas.height);
  ctx.closePath();
  ctx.fill();

  // Crisp 5-point white star on the left
  const cx = 132;
  const cy = canvas.height / 2;
  const outerR = 54;
  const innerR = 23;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // Bold "BUY" text on the right
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 96px "Segoe UI", Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('BUY', 214, canvas.height / 2 + 4);

  sharedBlueFlagTexture = new THREE.CanvasTexture(canvas);
  sharedBlueFlagTexture.anisotropy = 4;
  sharedBlueFlagTexture.colorSpace = THREE.SRGBColorSpace;
  return sharedBlueFlagTexture;
}

/**
 * Create a floating billboard Sprite label above each building showing
 * ticker + nameZh (and a bright blue flag badge if buySignal).
 */
function createBuildingLabelSprite(company, palette) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 144;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const pad = 10;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;

  // Glassy dark pill
  ctx.beginPath();
  ctx.roundRect(pad, pad, w, h, 24);
  ctx.fillStyle = 'rgba(7, 12, 24, 0.88)';
  ctx.fill();

  ctx.lineWidth = 4;
  ctx.strokeStyle = company.buySignal ? '#38bdf8' : palette.hex;
  ctx.stroke();

  // Valuation color bar on the left
  ctx.beginPath();
  ctx.roundRect(pad + 14, pad + 20, 12, h - 40, 6);
  ctx.fillStyle = palette.hex;
  ctx.fill();

  // Ticker (top row)
  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 44px "Segoe UI", Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(company.ticker || company.id, pad + 42, pad + 46);

  // Chinese company name (bottom row)
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 34px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
  ctx.fillText(company.nameZh || company.name || '', pad + 42, pad + 92);

  // Blue flag badge if buySignal
  if (company.buySignal) {
    const bx = canvas.width - pad - 142;
    const by = pad + 22;
    const bw = 124;
    const bh = 52;

    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 14);
    ctx.fillStyle = '#2563eb';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#7dd3fc';
    ctx.stroke();

    // Mini flag glyph + BUY
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 28px "Segoe UI", Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚑ BUY', bx + bw / 2, by + bh / 2 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 1,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(9.6, 2.7, 1);
  return sprite;
}

/**
 * Build an animated Blue Flag mounted on a metallic rooftop flagpole.
 */
function createBlueFlagAssembly(crownTopY, phaseSeed) {
  const flagGroup = new THREE.Group();
  flagGroup.position.set(0, crownTopY, 0);

  const poleHeight = 6.4;

  // Metallic flagpole
  const poleGeo = new THREE.CylinderGeometry(0.11, 0.14, poleHeight, 10);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.85,
    roughness: 0.22,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.2,
  });
  const pole = new THREE.Mesh(poleGeo, poleMat);
  pole.position.y = poleHeight * 0.5;
  flagGroup.add(pole);

  // Luminous finial orb at top of flagpole
  const finialGeo = new THREE.SphereGeometry(0.26, 12, 12);
  const finialMat = new THREE.MeshStandardMaterial({
    color: 0x7dd3fc,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.5,
    roughness: 0.2,
    metalness: 0.3,
  });
  const finial = new THREE.Mesh(finialGeo, finialMat);
  finial.position.y = poleHeight + 0.14;
  flagGroup.add(finial);

  // Subtle glowing blue beacon ring at pole base on roof
  const beaconGeo = new THREE.RingGeometry(0.45, 0.88, 24);
  const beaconMat = new THREE.MeshBasicMaterial({
    color: BUY_FLAG_ACCENT,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
  });
  const beacon = new THREE.Mesh(beaconGeo, beaconMat);
  beacon.rotation.x = -Math.PI / 2;
  beacon.position.y = 0.06;
  flagGroup.add(beacon);

  // Subdivided waving Blue Flag cloth
  const flagWidth = 4.6;
  const flagHeight = 2.6;
  const flagGeo = new THREE.PlaneGeometry(flagWidth, flagHeight, 14, 6);
  // Shift geometry so x = 0 attaches directly to the flagpole
  flagGeo.translate(flagWidth * 0.5 + 0.08, 0, 0);

  // Store rest positions for clean wave deformation
  const posAttr = flagGeo.attributes.position;
  const basePositions = new Float32Array(posAttr.array.length);
  basePositions.set(posAttr.array);

  const flagMat = new THREE.MeshStandardMaterial({
    map: getBlueFlagTexture(),
    color: 0xffffff,
    emissive: BUY_FLAG_COLOR,
    emissiveIntensity: 0.85,
    roughness: 0.32,
    metalness: 0.12,
    side: THREE.DoubleSide,
  });

  const flagMesh = new THREE.Mesh(flagGeo, flagMat);
  flagMesh.position.y = poleHeight - flagHeight * 0.5 - 0.12;
  flagGroup.add(flagMesh);

  return {
    group: flagGroup,
    poleHeight,
    flagMesh,
    flagGeo,
    basePositions,
    flagWidth,
    phase: phaseSeed,
    materials: [poleMat, finialMat, flagMat],
    beaconMat,
  };
}

/**
 * Create all architectural company skyscrapers, blue buy-signal flags,
 * floating labels, and return the interactive building controller.
 */
export function createBuildings(scene, companies) {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'CompanyBuildings';

  const meshes = [];
  const entries = new Map();
  const flagControllers = [];

  let selectedId = null;
  let hoveredId = null;
  let activeFilter = 'ALL';
  let labelsVisible = true;

  companies.forEach((company, index) => {
    const valuation = company.valuation in VALUATION_PALETTE ? company.valuation : 'fair';
    const palette = VALUATION_PALETTE[valuation];

    // Height = Stock Price (priceUSD)
    const priceUSD = Math.max(Number(company.priceUSD) || 1, 1);
    const height = THREE.MathUtils.clamp(4 + Math.pow(priceUSD, 0.52) * 1.65, 6, 38);

    // Width & Depth = P/E Ratio (pe)
    const pe = Math.max(Number(company.pe) || 12, 1);
    const width = THREE.MathUtils.clamp(2.6 + Math.min(pe, 95) * 0.065, 3.2, 8.8);
    const depth = width;

    const px = company.position?.x ?? 0;
    const pz = company.position?.z ?? 0;

    const bGroup = new THREE.Group();
    bGroup.name = `Building_${company.id}`;
    bGroup.position.set(px, 0, pz);

    const buildingMaterials = [];
    const glowMaterials = [];

    const registerMesh = (mesh) => {
      mesh.userData.companyId = company.id;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      meshes.push(mesh);
      return mesh;
    };

    // 1. Ground Plinth
    const plinthH = 0.48;
    const plinthGeo = new THREE.BoxGeometry(width * 1.18, plinthH, depth * 1.18);
    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x111a2e,
      roughness: 0.5,
      metalness: 0.65,
      emissive: palette.dark,
      emissiveIntensity: 0.25,
    });
    buildingMaterials.push({ mat: plinthMat, baseEmissive: 0.25 });
    const plinth = registerMesh(new THREE.Mesh(plinthGeo, plinthMat));
    plinth.position.y = plinthH * 0.5;
    bGroup.add(plinth);

    // 2. Tiered Lobby Base
    const baseH = Math.min(2.2, height * 0.16);
    const baseGeo = new THREE.BoxGeometry(width * 1.05, baseH, depth * 1.05);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x162238,
      roughness: 0.4,
      metalness: 0.55,
      emissive: palette.emissive,
      emissiveIntensity: 0.18,
    });
    buildingMaterials.push({ mat: baseMat, baseEmissive: 0.18 });
    const baseMesh = registerMesh(new THREE.Mesh(baseGeo, baseMat));
    baseMesh.position.y = plinthH + baseH * 0.5;
    bGroup.add(baseMesh);

    // 3. Main Tower with Procedural Glowing Window Texture
    const upperTierH = Math.max(1.2, height * 0.2);
    const mainTowerH = Math.max(2.6, height - baseH - upperTierH);
    const texSet = getWindowTextures(valuation, index % 4);

    // Clone texture wrapper if needed for repeat scaling, sharing underlying canvas image
    const mainMap = texSet.map.clone();
    mainMap.needsUpdate = true;
    const repeatY = Math.max(1, Math.round(mainTowerH / 7.5));
    const repeatX = Math.max(1, Math.round(width / 4.2));
    mainMap.repeat.set(repeatX, repeatY);

    const mainEmissive = texSet.emissiveMap.clone();
    mainEmissive.needsUpdate = true;
    mainEmissive.repeat.set(repeatX, repeatY);

    const mainMat = new THREE.MeshStandardMaterial({
      map: mainMap,
      emissiveMap: mainEmissive,
      color: 0xe2e8f0,
      emissive: 0xffffff,
      emissiveIntensity: 0.82,
      roughness: 0.34,
      metalness: 0.42,
    });
    buildingMaterials.push({ mat: mainMat, baseEmissive: 0.82 });

    const roofCapMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.55,
      metalness: 0.5,
      emissive: palette.dark,
      emissiveIntensity: 0.25,
    });
    buildingMaterials.push({ mat: roofCapMat, baseEmissive: 0.25 });

    const mainGeo = new THREE.BoxGeometry(width, mainTowerH, depth);
    const mainMesh = registerMesh(
      new THREE.Mesh(mainGeo, [mainMat, mainMat, roofCapMat, roofCapMat, mainMat, mainMat])
    );
    const mainBottomY = plinthH + baseH;
    mainMesh.position.y = mainBottomY + mainTowerH * 0.5;
    bGroup.add(mainMesh);

    // 4. Upper Architectural Setback Tier
    const upperW = width * 0.84;
    const upperD = depth * 0.84;
    const upperGeo = new THREE.BoxGeometry(upperW, upperTierH, upperD);
    const upperMesh = registerMesh(
      new THREE.Mesh(upperGeo, [mainMat, mainMat, roofCapMat, roofCapMat, mainMat, mainMat])
    );
    const upperBottomY = mainBottomY + mainTowerH;
    upperMesh.position.y = upperBottomY + upperTierH * 0.5;
    bGroup.add(upperMesh);

    // 5. Glowing Valuation Roof Trim (Main Shoulder + Upper Crown Trim)
    const trimMat = new THREE.MeshStandardMaterial({
      color: palette.color,
      emissive: palette.color,
      emissiveIntensity: 1.35,
      roughness: 0.22,
      metalness: 0.35,
    });
    buildingMaterials.push({ mat: trimMat, baseEmissive: 1.35 });
    glowMaterials.push(trimMat);

    const shoulderTrimGeo = new THREE.BoxGeometry(width * 1.03, 0.22, depth * 1.03);
    const shoulderTrim = new THREE.Mesh(shoulderTrimGeo, trimMat);
    shoulderTrim.position.y = upperBottomY + 0.05;
    shoulderTrim.userData.companyId = company.id;
    bGroup.add(shoulderTrim);

    const topTrimGeo = new THREE.BoxGeometry(upperW * 1.04, 0.24, upperD * 1.04);
    const topTrim = new THREE.Mesh(topTrimGeo, trimMat);
    const upperTopY = upperBottomY + upperTierH;
    topTrim.position.y = upperTopY + 0.08;
    topTrim.userData.companyId = company.id;
    bGroup.add(topTrim);

    // 6. Rooftop Crown / Mechanical Penthouse
    const crownH = 0.82;
    const crownGeo = new THREE.BoxGeometry(upperW * 0.66, crownH, upperD * 0.66);
    const crownMat = new THREE.MeshStandardMaterial({
      color: 0x131e33,
      roughness: 0.45,
      metalness: 0.65,
      emissive: palette.emissive,
      emissiveIntensity: 0.22,
    });
    buildingMaterials.push({ mat: crownMat, baseEmissive: 0.22 });
    const crownMesh = registerMesh(new THREE.Mesh(crownGeo, crownMat));
    crownMesh.position.y = upperTopY + 0.16 + crownH * 0.5;
    bGroup.add(crownMesh);

    const crownTopY = upperTopY + 0.16 + crownH;

    // 7. Ground Selection & Hover Highlight Ring
    const ringOuter = Math.max(width, depth) * 0.88;
    const ringInner = ringOuter - 0.32;
    const highlightRingGeo = new THREE.RingGeometry(ringInner, ringOuter, 32);
    const highlightRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    const highlightRing = new THREE.Mesh(highlightRingGeo, highlightRingMat);
    highlightRing.rotation.x = -Math.PI / 2;
    highlightRing.position.y = 0.08;
    bGroup.add(highlightRing);

    // 8. Blue Flag for buySignal === true
    let flagAssembly = null;
    if (company.buySignal) {
      flagAssembly = createBlueFlagAssembly(crownTopY, index * 0.95);
      // Tag flagpole & flag so clicking the flag also selects the company
      flagAssembly.flagMesh.userData.companyId = company.id;
      meshes.push(flagAssembly.flagMesh);
      bGroup.add(flagAssembly.group);
      flagControllers.push(flagAssembly);
    }

    // 9. Floating Billboard Sprite Label
    const labelSprite = createBuildingLabelSprite(company, palette);
    const labelY = flagAssembly ? crownTopY + flagAssembly.poleHeight + 2.5 : crownTopY + 2.6;
    labelSprite.position.set(0, labelY, 0);
    labelSprite.visible = labelsVisible;
    bGroup.add(labelSprite);

    rootGroup.add(bGroup);

    entries.set(company.id, {
      company,
      palette,
      group: bGroup,
      position: new THREE.Vector3(px, 0, pz),
      height: crownTopY,
      width,
      depth,
      buildingMaterials,
      glowMaterials,
      highlightRing,
      highlightRingMat,
      flagAssembly,
      labelSprite,
      baseLabelY: labelY,
      matchesFilter: true,
    });
  });

  scene.add(rootGroup);

  function matchesCurrentFilter(company) {
    if (activeFilter === 'US') return company.market === 'US';
    if (activeFilter === 'TW') return company.market === 'TW';
    if (activeFilter === 'BUY') return Boolean(company.buySignal);
    return true;
  }

  function applyVisualState(entry) {
    const isSelected = entry.company.id === selectedId;
    const isHovered = entry.company.id === hoveredId;
    const matched = matchesCurrentFilter(entry.company);
    entry.matchesFilter = matched;

    const dimmed = !matched && !isSelected;
    const targetOpacity = dimmed ? 0.2 : 1.0;
    const emissiveScale = isSelected ? 1.55 : isHovered ? 1.25 : dimmed ? 0.2 : 1.0;

    for (const item of entry.buildingMaterials) {
      item.mat.emissiveIntensity = item.baseEmissive * emissiveScale;
      if (dimmed) {
        item.mat.transparent = true;
        item.mat.opacity = targetOpacity;
        item.mat.depthWrite = false;
      } else {
        item.mat.transparent = false;
        item.mat.opacity = 1.0;
        item.mat.depthWrite = true;
      }
      item.mat.needsUpdate = true;
    }

    if (entry.flagAssembly) {
      for (const fm of entry.flagAssembly.materials) {
        if (dimmed) {
          fm.transparent = true;
          fm.opacity = 0.22;
          fm.depthWrite = false;
        } else {
          fm.transparent = false;
          fm.opacity = 1.0;
          fm.depthWrite = true;
        }
        fm.needsUpdate = true;
      }
      entry.flagAssembly.beaconMat.opacity = dimmed ? 0.15 : 0.8;
    }

    // Label opacity & scale emphasis
    entry.labelSprite.material.opacity = dimmed ? 0.22 : 1.0;
    const labelScale = isSelected ? 1.16 : isHovered ? 1.08 : 1.0;
    entry.labelSprite.scale.set(9.6 * labelScale, 2.7 * labelScale, 1);

    // Selection / hover ring
    if (isSelected) {
      entry.highlightRingMat.color.setHex(0x38bdf8);
      entry.highlightRingMat.opacity = 0.92;
    } else if (isHovered) {
      entry.highlightRing.scale.set(1, 1, 1);
      entry.labelSprite.position.y = entry.baseLabelY;
      entry.highlightRingMat.color.setHex(0xf8fafc);
      entry.highlightRingMat.opacity = 0.58;
    } else {
      entry.highlightRing.scale.set(1, 1, 1);
      entry.labelSprite.position.y = entry.baseLabelY;
      entry.highlightRingMat.opacity = 0.0;
    }
  }

  function refreshAllStates() {
    for (const entry of entries.values()) {
      applyVisualState(entry);
    }
  }

  return {
    group: rootGroup,
    meshes,

    getBuildingCenter(id) {
      const entry = entries.get(id);
      if (!entry) return null;
      return new THREE.Vector3(entry.position.x, entry.height * 0.5, entry.position.z);
    },

    getBuildingTop(id) {
      const entry = entries.get(id);
      if (!entry) return null;
      return new THREE.Vector3(entry.position.x, entry.height, entry.position.z);
    },

    setSelected(id) {
      const prev = selectedId;
      selectedId = id || null;
      if (prev && entries.has(prev)) applyVisualState(entries.get(prev));
      if (selectedId && entries.has(selectedId)) applyVisualState(entries.get(selectedId));
    },

    setHovered(id) {
      const prev = hoveredId;
      hoveredId = id || null;
      if (prev && entries.has(prev)) applyVisualState(entries.get(prev));
      if (hoveredId && entries.has(hoveredId)) applyVisualState(entries.get(hoveredId));
    },

    setMarketFilter(filter) {
      activeFilter = filter || 'ALL';
      refreshAllStates();
    },

    setLabelsVisible(visible) {
      labelsVisible = Boolean(visible);
      for (const entry of entries.values()) {
        entry.labelSprite.visible = labelsVisible;
      }
    },

    update(dt, elapsed) {
      // 1. Smoothly wave all Blue Flags in the wind
      for (const fc of flagControllers) {
        const pos = fc.flagGeo.attributes.position;
        const base = fc.basePositions;
        const count = pos.count;

        for (let i = 0; i < count; i++) {
          const i3 = i * 3;
          const bx = base[i3];
          const by = base[i3 + 1];

          // Normalized distance from flagpole (0 at pole -> 1 at trailing edge)
          const u = Math.max(0, (bx - 0.08) / fc.flagWidth);
          const wave1 = Math.sin(elapsed * 4.4 + fc.phase - u * 5.0) * 0.36 * u;
          const wave2 = Math.sin(elapsed * 7.2 + fc.phase * 1.7 - u * 8.5 + by * 0.8) * 0.09 * u;

          pos.array[i3 + 2] = wave1 + wave2;
          // Subtle vertical billow near trailing edge
          pos.array[i3 + 1] = by + Math.cos(elapsed * 3.6 + fc.phase - u * 3.8) * 0.06 * u;
        }
        pos.needsUpdate = true;
        fc.flagGeo.computeVertexNormals();

        // Gentle pulse on roof blue beacon
        if (fc.beaconMat.opacity > 0.2) {
          fc.beaconMat.opacity = 0.62 + Math.sin(elapsed * 3.2 + fc.phase) * 0.25;
        }
      }

      // 2. Pulse selected building ring & subtle label float
      if (selectedId && entries.has(selectedId)) {
        const sel = entries.get(selectedId);
        const s = 1.0 + Math.sin(elapsed * 4.2) * 0.07;
        sel.highlightRing.scale.set(s, s, 1);
        sel.highlightRingMat.opacity = 0.72 + Math.sin(elapsed * 4.2) * 0.24;
        sel.labelSprite.position.y = sel.baseLabelY + Math.sin(elapsed * 3.0) * 0.35;
      }
    },
  };
}
