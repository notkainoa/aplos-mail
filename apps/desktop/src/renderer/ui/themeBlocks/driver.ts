/**
 * Theme blocks drive the Paper tokens live (RETHINK Part 3 item 26). The active theme block's colours for the
 * scheme now on screen go on the core's root as CSS custom properties, with every transition off for the switch
 * (DESIGN 4.8), and each panel gets the new theme through the host protocol (`wall.theme`), so the kit in every
 * frame re-themes without a reload. A theme the loader skipped (B4's contrast check failed) changes nothing: the
 * last good theme stays and the reason waits for Settings.
 */
import {
  PAPER_COLOR_TOKENS,
  type PaperColorToken,
  type ThemeScheme,
} from '@aplos/contract/panels/kit';
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import { themeHooks } from '../generated/motion';
import { isSafeColor } from '../kit/theme';
import {
  CORE_ONLY_TOKENS,
  type ThemeBlockState,
  type ThemeBlockView,
  type ThemeSkip,
} from './port';

/** The core root takes every colour a theme block sets; panels get the contract's Paper tokens only. */
const CORE_TOKENS = [...PAPER_COLOR_TOKENS, ...CORE_ONLY_TOKENS] as const;

/** The part of the core's root element the driver writes. */
export interface ThemeDriverRoot {
  readonly style: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

export interface ThemeDriverOptions {
  readonly root: ThemeDriverRoot;
  /** A token's value as the page computes it now (tokens.css under any theme overrides). */
  readonly read: (token: PaperColorToken) => string;
  /** Runs once the switch frame has painted, to turn transitions back on. */
  readonly afterFrame: (callback: () => void) => void;
  /** Calls back when light or night changes on the root; returns the unsubscribe. */
  readonly watchScheme?: (onChange: () => void) => () => void;
}

export interface ThemeDriver {
  /** A new state from the port: applied if it carries no skip, otherwise the last good theme stays. */
  offer(state: ThemeBlockState): void;
  /** Re-applies for the scheme now on the root (the Theme setting or the system flipped light and night). */
  refresh(): void;
  /** The theme every panel reads (`readTheme`, `init`). */
  current(): PanelTheme;
  /** The theme block in use, or undefined for plain Paper. */
  active(): ThemeBlockView | undefined;
  /** The skip Settings shows, if the last offer was refused. */
  skipped(): ThemeSkip | undefined;
  /** Every change of the panels' theme, to push through each `wall.theme`. */
  subscribe(listener: (theme: PanelTheme) => void): () => void;
  /** Every change of the skip, for Settings. */
  subscribeSkipped(listener: (skip: ThemeSkip | undefined) => void): () => void;
  dispose(): void;
}

export function schemeOfRoot(root: Pick<ThemeDriverRoot, 'getAttribute'>): ThemeScheme {
  return root.getAttribute(themeHooks.theme) === 'dark' ? 'night' : 'light';
}

function writeColours(
  root: ThemeDriverRoot,
  theme: ThemeBlockView | undefined,
  scheme: ThemeScheme,
): void {
  const colours = theme?.[scheme === 'night' ? 'night' : 'light'] ?? {};
  for (const token of CORE_TOKENS) {
    const value = colours[token];
    if (typeof value === 'string' && isSafeColor(value)) root.style.setProperty(token, value);
    else root.style.removeProperty(token);
  }
}

function snapshotTheme(scheme: ThemeScheme, read: ThemeDriverOptions['read']): PanelTheme {
  const colors = {} as Record<PaperColorToken, string>;
  for (const token of PAPER_COLOR_TOKENS) colors[token] = read(token).trim();
  return { scheme, colors };
}

export function createThemeDriver(options: ThemeDriverOptions): ThemeDriver {
  const { root, read, afterFrame } = options;
  const listeners = new Set<(theme: PanelTheme) => void>();
  const skipListeners = new Set<(skip: ThemeSkip | undefined) => void>();
  let good: ThemeBlockView | undefined;
  let skip: ThemeSkip | undefined;
  let scheme = schemeOfRoot(root);
  let theme = snapshotTheme(scheme, read);
  let switches = 0;

  function apply(): void {
    scheme = schemeOfRoot(root);
    switches += 1;
    const mine = switches;
    root.setAttribute(themeHooks.switching, '');
    writeColours(root, good, scheme);
    theme = snapshotTheme(scheme, read);
    afterFrame(() => {
      if (mine === switches) root.removeAttribute(themeHooks.switching);
    });
    for (const listener of [...listeners]) listener(theme);
  }

  function setSkip(next: ThemeSkip | undefined): void {
    if (skip?.name === next?.name && skip?.reason === next?.reason) return;
    skip = next;
    for (const listener of [...skipListeners]) listener(skip);
  }

  const unwatch = options.watchScheme?.(() => {
    if (schemeOfRoot(root) !== scheme) apply();
  });

  return {
    offer(state) {
      const refused = state.skipped[0];
      setSkip(refused);
      if (refused) return;
      good = state.theme;
      apply();
    },
    refresh: apply,
    current: () => theme,
    active: () => good,
    skipped: () => skip,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeSkipped(listener) {
      skipListeners.add(listener);
      return () => skipListeners.delete(listener);
    },
    dispose() {
      unwatch?.();
      listeners.clear();
      skipListeners.clear();
    },
  };
}

/** The driver on the document root in a browser: computed token values, a frame callback, a `data-theme` watcher. */
export function createDocumentThemeDriver(
  root: HTMLElement = document.documentElement,
): ThemeDriver {
  const view = root.ownerDocument.defaultView ?? window;
  return createThemeDriver({
    root,
    read: token => view.getComputedStyle(root).getPropertyValue(token),
    afterFrame: callback => view.requestAnimationFrame(() => view.requestAnimationFrame(callback)),
    watchScheme(onChange) {
      const observer = new view.MutationObserver(onChange);
      observer.observe(root, { attributes: true, attributeFilter: [themeHooks.theme] });
      return () => observer.disconnect();
    },
  });
}

/** Feeds the driver from the port: the first read, then every change. Returns the unsubscribe. */
export function connectThemePort(
  driver: ThemeDriver,
  port: {
    read(): Promise<ThemeBlockState>;
    subscribe(onChange: (state: ThemeBlockState) => void): () => void;
  },
): () => void {
  let live = true;
  const unsubscribe = port.subscribe(state => driver.offer(state));
  void port.read().then(
    state => {
      if (live) driver.offer(state);
    },
    () => undefined,
  );
  return () => {
    live = false;
    unsubscribe();
  };
}
