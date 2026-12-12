/**
 * Renderer unit tests for `BlockPreviewHost`:
 * - Confused-deputy defense in `PanelFilePreview` (only offer "Review access" when the opened manifest matches the installed manifest)
 * - Calm Paper error copy in `InvalidFilePreview` (filename title, plain reason, Close button only — never "Shared rule" or "Add")
 * - Monotonic React key via `blockPreviewKey` (never embeds full block text)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PanelManifest } from '@aplos/contract/panels/manifest';
import {
  BlockPreviewHost,
  INVALID_PREVIEW_CLOSE_ID,
  REVIEW_PANEL_ACCESS_ID,
  blockPreviewKey,
  manifestsMatch,
} from '../../src/renderer/shell/BlockPreviewHost';
import { showPanelsForTest } from '../../src/renderer/shell/panels/installs';

const SAFE_MANIFEST: PanelManifest = {
  name: 'soccer-board',
  title: 'Soccer board',
  mail: ['soccer'],
  depth: 'record',
  commands: [{ id: 'refresh', label: 'Refresh schedule' }],
  irreversible: [],
};

const RISKY_INSTALLED_MANIFEST: PanelManifest = {
  name: 'soccer-board',
  title: 'Soccer board',
  mail: 'all',
  depth: 'fullText',
  commands: [{ id: 'refresh', label: 'Refresh schedule' }],
  irreversible: ['deleteForever'],
};

test('manifestsMatch compares panel manifests canonically regardless of key order', () => {
  const reordered: PanelManifest = {
    irreversible: [],
    commands: [{ label: 'Refresh schedule', id: 'refresh' }],
    depth: 'record',
    mail: ['soccer'],
    title: 'Soccer board',
    name: 'soccer-board',
  };
  assert.equal(manifestsMatch(SAFE_MANIFEST, reordered), true);
  assert.equal(manifestsMatch(SAFE_MANIFEST, RISKY_INSTALLED_MANIFEST), false);
  assert.equal(manifestsMatch(SAFE_MANIFEST, { ...SAFE_MANIFEST, commands: [] }), false);
  assert.equal(manifestsMatch(SAFE_MANIFEST, { ...SAFE_MANIFEST, held: ['rsvp'] }), false);
});

test('PanelFilePreview refuses Review access and warns when installed panel has a different manifest', t => {
  t.after(() => showPanelsForTest({ panels: [] }));

  showPanelsForTest({
    panels: [
      {
        manifest: RISKY_INSTALLED_MANIFEST,
        source: 'user',
        grant: null,
        asksMore: false,
      },
    ],
  });

  const html = renderToStaticMarkup(
    createElement(BlockPreviewHost, { args: { kind: 'panel', manifest: SAFE_MANIFEST } }),
  );
  assert.match(html, /different manifest/i);
  assert.match(html, /Nothing was changed/i);
  assert.equal(html.includes('Review access'), false);
  assert.equal(html.includes(REVIEW_PANEL_ACCESS_ID), false);
  assert.equal(html.includes('waiting for your access choice'), false);
});

test('PanelFilePreview warns when a default panel has the same name with a different manifest', t => {
  t.after(() => showPanelsForTest({ panels: [] }));

  showPanelsForTest({
    panels: [
      {
        manifest: RISKY_INSTALLED_MANIFEST,
        source: 'default',
        grant: null,
        asksMore: false,
      },
    ],
  });

  const html = renderToStaticMarkup(
    createElement(BlockPreviewHost, { args: { kind: 'panel', manifest: SAFE_MANIFEST } }),
  );
  assert.match(
    html,
    /Aplos already includes a panel named soccer-board with a different manifest/i,
  );
  assert.equal(html.includes('Review access'), false);
});

test('PanelFilePreview offers Review access with Return hint when installed panel manifest matches and needs access', t => {
  t.after(() => showPanelsForTest({ panels: [] }));

  showPanelsForTest({
    panels: [
      {
        manifest: {
          irreversible: [],
          commands: [{ label: 'Refresh schedule', id: 'refresh' }],
          depth: 'record',
          mail: ['soccer'],
          title: 'Soccer board',
          name: 'soccer-board',
        },
        source: 'user',
        grant: null,
        asksMore: false,
      },
    ],
  });

  const html = renderToStaticMarkup(
    createElement(BlockPreviewHost, { args: { kind: 'panel', manifest: SAFE_MANIFEST } }),
  );
  assert.match(html, /Review access/);
  assert.ok(html.includes(`id="${REVIEW_PANEL_ACCESS_ID}"`));
  assert.match(html, /waiting for your access choice/i);
  assert.equal(html.includes('different manifest'), false);
});

test('InvalidFilePreview renders honest Paper error copy with Close only and never Shared rule or Add', () => {
  const html = renderToStaticMarkup(
    createElement(BlockPreviewHost, {
      args: {
        kind: 'invalid',
        name: 'broken',
        reason: 'That file is too large to be a block.',
      },
    }),
  );

  assert.match(html, /broken\.json/);
  assert.match(html, /That file is too large to be a block\./);
  assert.match(html, /Nothing was added or changed\./);
  assert.ok(html.includes(`id="${INVALID_PREVIEW_CLOSE_ID}"`));
  assert.match(html, /Close/);
  assert.equal(html.includes('Shared rule'), false);
  assert.equal(html.includes('Add shared block'), false);
  assert.equal(html.includes('Nothing is added until you press Add'), false);

  const alreadyHasExt = renderToStaticMarkup(
    createElement(BlockPreviewHost, {
      args: {
        kind: 'invalid',
        name: 'manifest.json',
        reason: 'Invalid panel manifest: $schema is not supported in panel manifests.',
      },
    }),
  );
  assert.ok(alreadyHasExt.includes('manifest.json'));
  assert.equal(alreadyHasExt.includes('manifest.json.json'), false);
});

test('blockPreviewKey uses monotonic ids without embedding file contents', () => {
  const hugeText = JSON.stringify({ match: { sender: 'a'.repeat(20_000) }, actions: [] });
  const first = {
    ref: { kind: 'rule' as const, name: 'big-rule' },
    text: hugeText,
    change: 'shared' as const,
  };
  const second = {
    ref: { kind: 'rule' as const, name: 'big-rule' },
    text: hugeText,
    change: 'shared' as const,
  };
  const k1 = blockPreviewKey(first);
  const k1Again = blockPreviewKey(first);
  const k2 = blockPreviewKey(second);
  assert.equal(k1, k1Again);
  assert.notEqual(k1, k2);
  assert.match(k1, /^block-preview-\d+$/);
  assert.ok(k1.length < 40);
});
