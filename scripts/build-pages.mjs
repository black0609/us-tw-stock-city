#!/usr/bin/env node
/**
 * Build static GitHub Pages bundle for US & Taiwan Stock Supply & Demand 3D City.
 * Copies index.html, css/, js/, writes .nojekyll, and generates api/market.json
 * by reusing the existing Netlify Edge Function handler.
 *
 * Pure Node.js ES Module (zero external dependencies).
 *
 * Usage:
 *   node scripts/build-pages.mjs [--out <dir>]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Assemble the static GitHub Pages site into `outDir`.
 * @param {{ rootDir?: string, outDir?: string }} [options]
 */
export async function buildPagesSite({
  rootDir = DEFAULT_ROOT_DIR,
  outDir = path.join(rootDir, '_site'),
} = {}) {
  const absRoot = path.resolve(rootDir);
  const absOut = path.resolve(outDir);

  // Clean and recreate output directory
  await fs.rm(absOut, { recursive: true, force: true });
  await fs.mkdir(absOut, { recursive: true });

  // Copy static assets
  await fs.copyFile(path.join(absRoot, 'index.html'), path.join(absOut, 'index.html'));
  await fs.cp(path.join(absRoot, 'css'), path.join(absOut, 'css'), { recursive: true });
  await fs.cp(path.join(absRoot, 'js'), path.join(absOut, 'js'), { recursive: true });

  // Disable Jekyll processing on GitHub Pages
  await fs.writeFile(path.join(absOut, '.nojekyll'), '', 'utf8');

  // Generate static api/market.json from the existing Edge Function handler
  const marketApiPath = path.join(absRoot, 'netlify', 'edge-functions', 'market-api.js');
  const marketApiMod = await import(`${pathToFileURL(marketApiPath).href}?t=${Date.now()}`);
  const handler = marketApiMod.default;
  if (typeof handler !== 'function') {
    throw new Error(`Expected default export function in ${marketApiPath}`);
  }

  const req = new Request('https://black0609.github.io/us-tw-stock-city/api/market');
  const res = await handler(req, { server: { region: 'github-pages' } });
  if (res.status !== 200) {
    throw new Error(`market-api handler returned HTTP ${res.status}`);
  }

  const jsonText = await res.text();
  const apiOutDir = path.join(absOut, 'api');
  await fs.mkdir(apiOutDir, { recursive: true });
  const marketJsonPath = path.join(apiOutDir, 'market.json');
  await fs.writeFile(marketJsonPath, jsonText, 'utf8');

  const payload = JSON.parse(jsonText);
  return {
    rootDir: absRoot,
    outDir: absOut,
    marketJsonPath,
    summary: payload.summary,
    updatedAt: payload.updatedAt,
  };
}

function parseOutDir(argv = process.argv) {
  const args = argv.slice(2);
  const idx = args.indexOf('--out');
  if (idx !== -1 && args[idx + 1]) {
    return path.resolve(args[idx + 1]);
  }
  return undefined;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  const outDir = parseOutDir(process.argv);
  buildPagesSite({ outDir }).then(
    (result) => {
      console.log(
        `[build-pages] Built ${result.outDir} (${result.summary?.totalCompanies ?? 0} companies, ${result.summary?.totalLinks ?? 0} links, updatedAt=${result.updatedAt})`
      );
    },
    (err) => {
      console.error('[build-pages] Fatal error:', err?.stack || err?.message || err);
      process.exit(1);
    }
  );
}
