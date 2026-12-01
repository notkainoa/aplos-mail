import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PaperColorToken, ThemeScheme, ThemeTokens } from '@aplos/contract/panels/kit';
import { themeHooks } from '../generated/motion';

/** The attribute value tokens.css keys night on (`:root[data-theme="dark"]`). */
const NIGHT_ATTR = 'dark';

const TOKEN_SET: ReadonlySet<string> = new Set(PAPER_COLOR_TOKENS);

/** A colour the theme file supplies: one CSS value, never a second declaration or a rule. */
export function isSafeColor(value: string): boolean {
  return value.length > 0 && value.length <= 100 && !/[;{}<>\\]|url\(|expression\(/i.test(value);
}

export function isPaperColorToken(name: string): name is PaperColorToken {
  return TOKEN_SET.has(name);
}

/** The scheme the core's theme message names; a scheme this kit does not know reads as light. */
export function schemeOf(scheme: string): ThemeScheme {
  return scheme === 'night' ? 'night' : 'light';
}

/** The core's theme message (PanelTheme) as kit tokens: unknown schemes read light, unknown tokens are dropped. */
export function themeTokensFrom(theme: {
  readonly scheme: string;
  readonly colors: Readonly<Partial<Record<string, string>>>;
}): ThemeTokens {
  const colors: Partial<Record<PaperColorToken, string>> = {};
  for (const [name, value] of Object.entries(theme.colors)) {
    if (isPaperColorToken(name) && typeof value === 'string') colors[name] = value;
  }
  return { scheme: schemeOf(theme.scheme), colors: colors as Record<PaperColorToken, string> };
}

function requestFrame(root: HTMLElement): (callback: () => void) => void {
  const view = root.ownerDocument?.defaultView;
  if (view?.requestAnimationFrame) return callback => view.requestAnimationFrame(() => callback());
  return callback => setTimeout(callback, 0);
}

/**
 * Sets every Paper colour token as a CSS custom property on `root` and marks the scheme the way tokens.css reads it.
 * A token the theme leaves out keeps the kit's own value for the scheme. While the colours change, transitions are
 * off for a frame (DESIGN 4.8, `data-theme-switching`), so nothing on the page animates its colour.
 */
export function applyTheme(theme: ThemeTokens, root: HTMLElement): void {
  root.setAttribute(themeHooks.switching, 'true');
  if (theme.scheme === 'night') root.setAttribute(themeHooks.theme, NIGHT_ATTR);
  else root.removeAttribute(themeHooks.theme);
  root.setAttribute('data-scheme', theme.scheme);
  for (const token of PAPER_COLOR_TOKENS) {
    const value = theme.colors[token];
    if (typeof value === 'string' && isSafeColor(value)) root.style.setProperty(token, value);
    else root.style.removeProperty(token);
  }
  const frame = requestFrame(root);
  frame(() => frame(() => root.removeAttribute(themeHooks.switching)));
}
