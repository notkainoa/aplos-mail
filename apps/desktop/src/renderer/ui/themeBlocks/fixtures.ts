/**
 * Made-up theme blocks for the stories and tests, as theme files (`themes/*.json`): Paper as tokens.css has it, a theme of your own that keeps
 * Paper's contrast, and one that fails B4's contrast check, with the reason the loader gives it
 * (`apps/desktop/tests/visual/theme-blocks.test.ts` checks both against `checkThemeContrast`).
 */
import type { ThemeBlockState, ThemeBlockView } from './port';
import harbor from './themes/harbor.json';
import lowInk from './themes/low-ink.json';

export const HARBOR: ThemeBlockView = { name: 'harbor', ...harbor };

export const LOW_INK: ThemeBlockView = { name: 'low-ink', ...lowInk };

export const PAPER_STATE: ThemeBlockState = { skipped: [] };
export const HARBOR_STATE: ThemeBlockState = { theme: HARBOR, skipped: [] };

/** The first reason B4 gives `LOW_INK`, as the loader passes it on. */
export const LOW_INK_REASON =
  'Light: --keycap-ink on --keycap over --paper has 3.74:1 contrast (needs at least 4.5:1 for text — Keycap letter).';

/** What the port sends when you save `LOW_INK`: the loader skips it, so Paper would come back without the gate. */
export const LOW_INK_STATE: ThemeBlockState = {
  skipped: [{ name: LOW_INK.name, reason: LOW_INK_REASON }],
};
