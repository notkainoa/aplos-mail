/**
 * The default panels' build: every `screens/<name>/panel/index.html` becomes `dist/panels/<name>/`, and its page loads
 * classic scripts, since a sandboxed frame's opaque origin cannot fetch modules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import { classicPanelHtml, PANEL_MANIFEST_FILE, panelNames } from '../../../../vite.config';

test('every screen with a panel page is a default panel, and the reader is one', () => {
  assert.ok(panelNames().includes('reader'));
  const root = mkdtempSync(join(tmpdir(), 'aplos-panels-'));
  try {
    mkdirSync(join(root, 'home', 'panel'), { recursive: true });
    writeFileSync(join(root, 'home', 'panel', 'index.html'), '<!doctype html>');
    mkdirSync(join(root, 'lists', 'panel'), { recursive: true });
    mkdirSync(join(root, 'reader', 'panel'), { recursive: true });
    writeFileSync(join(root, 'reader', 'panel', 'index.html'), '<!doctype html>');
    writeFileSync(join(root, 'notes.md'), '');
    assert.deepEqual(panelNames(root), ['home', 'reader']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the built page loads its script as a classic deferred one, with no cross-origin request', () => {
  const built =
    '<script type="module" crossorigin src="./assets/index-a.js"></script>\n' +
    '<link rel="stylesheet" crossorigin href="./assets/style-b.css">';
  assert.equal(
    classicPanelHtml(built),
    '<script defer src="./assets/index-a.js"></script>\n' +
      '<link rel="stylesheet" href="./assets/style-b.css">',
  );
});

test('the reader ships a manifest, and every shipped manifest is valid and named for its folder', () => {
  const screens = join(import.meta.dirname, '..', '..', 'screens');
  const shipped = panelNames().filter(name =>
    existsSync(join(screens, name, 'panel', PANEL_MANIFEST_FILE)),
  );
  assert.ok(shipped.includes('reader'));
  for (const name of shipped) {
    const raw = readFileSync(join(screens, name, 'panel', PANEL_MANIFEST_FILE), 'utf8');
    assert.equal(PanelManifest.parse(JSON.parse(raw)).name, name);
  }
});
