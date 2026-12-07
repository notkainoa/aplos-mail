import test from 'node:test';
import assert from 'node:assert/strict';
import { checkThemeContrast } from '../../../../packages/engine/src/blocks/check/contrast';
import { checkBlockContent } from '../../../../packages/engine/src/blocks/loader/content-check';
import type { ThemeBlock } from '../../../../packages/engine/src/blocks/types';
import { HARBOR, LOW_INK, LOW_INK_REASON } from '../../src/renderer/ui/themeBlocks/fixtures';

const json = (view: typeof HARBOR) => JSON.stringify({ light: view.light, night: view.night });

test('the story theme of your own passes B4 contrast, so the loader keeps it', () => {
  assert.deepEqual(checkThemeContrast(JSON.parse(json(HARBOR)) as ThemeBlock).reasons, []);
  assert.equal(checkBlockContent('theme', json(HARBOR)).ok, true);
});

test('the story theme that fails B4 contrast is skipped by the loader with the reason the stories show', () => {
  assert.equal(checkThemeContrast(JSON.parse(json(LOW_INK)) as ThemeBlock).ok, false);
  const check = checkBlockContent('theme', json(LOW_INK));
  assert.deepEqual(check, { ok: false, reason: LOW_INK_REASON });
});
