import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPagesSite } from '../scripts/build-pages.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('buildPagesSite generates complete static GitHub Pages bundle with api/market.json', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stock-city-pages-'));
  const outDir = path.join(tmpDir, '_site');

  try {
    const result = await buildPagesSite({ rootDir: ROOT_DIR, outDir });
    assert.equal(result.outDir, outDir);

    const requiredFiles = [
      'index.html',
      '.nojekyll',
      path.join('css', 'style.css'),
      path.join('js', 'main.js'),
      path.join('js', 'data.js'),
      path.join('js', 'correlations.js'),
      path.join('js', 'leverage.js'),
      path.join('api', 'market.json'),
    ];

    for (const rel of requiredFiles) {
      const stat = await fs.stat(path.join(outDir, rel));
      assert.ok(stat.isFile(), `Expected file ${rel} in built Pages bundle`);
    }

    const rawJson = await fs.readFile(path.join(outDir, 'api', 'market.json'), 'utf8');
    const payload = JSON.parse(rawJson);

    assert.equal(payload.companies.length, 65);
    assert.ok(Array.isArray(payload.links) && payload.links.length >= 95);
    assert.equal(typeof payload.updatedAt, 'string');
    assert.ok(payload.updatedAt.length > 0);
    assert.equal(payload.edge?.region, 'github-pages');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
