/** The Paper colors a panel draws with (RETHINK Part 3 item 26), read from the core's live tokens. */
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PanelTheme } from '@aplos/contract/panels/protocol';

type Token = (typeof PAPER_COLOR_TOKENS)[number];

/** Every Paper color token, each read with `read`; the contract wants all of them. */
export function panelTheme(scheme: 'light' | 'night', read: (token: Token) => string): PanelTheme {
  const colors = {} as Record<Token, string>;
  for (const token of PAPER_COLOR_TOKENS) colors[token] = read(token).trim();
  return { scheme, colors };
}

/** The core page's theme now: `data-theme` on the root and the computed token values. */
export function liveTheme(root: HTMLElement = document.documentElement): PanelTheme {
  const style = getComputedStyle(root);
  const scheme = root.dataset.theme === 'dark' ? 'night' : 'light';
  return panelTheme(scheme, token => style.getPropertyValue(token));
}
