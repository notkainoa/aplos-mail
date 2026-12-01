/**
 * Theme contrast check (RETHINK.md Part 3 item 18, DESIGN.md §4.1).
 * Checks every text pair (4.5:1) and non-text pair (3:1) in both light and night,
 * resolving omitted tokens from Paper's defaults and compositing translucent colours.
 */
import type { ColourToken, HexColour, ThemeBlock, ThemeColours } from '../types';

export type ThemeMode = 'light' | 'night';
export type ContrastKind = 'text' | 'nontext';

export interface ContrastPair {
  readonly fg: ColourToken;
  readonly bg: ColourToken;
  readonly over?: ColourToken;
  /** When set, `bg` is mixed at this percentage over `over` (e.g. 70% dark swipe underlay). */
  readonly bgMixPercent?: number;
  readonly kind: ContrastKind;
  readonly modes?: readonly ThemeMode[];
  readonly usage: string;
}

export interface ContrastFailure {
  readonly mode: ThemeMode;
  readonly kind: ContrastKind;
  readonly fg: ColourToken;
  readonly bg: ColourToken;
  readonly over?: ColourToken;
  readonly ratio: number;
  readonly minimum: number;
  readonly usage: string;
  readonly reason: string;
}

export interface ThemeCheckResult {
  readonly ok: boolean;
  readonly failures: readonly ContrastFailure[];
  readonly reasons: readonly string[];
}

export const CONTRAST_MINIMUMS: Readonly<Record<ContrastKind, number>> = {
  text: 4.5,
  nontext: 3,
};

/**
 * Text (4.5:1) and non-text (3:1) token pairs from DESIGN.md §4.1 and `ui/tokens.json`.
 * `--line-strong` at rest is omitted (DESIGN decision 20: 1.3:1 calm field ring).
 * `--dim-inactive` is omitted (WCAG 1.4.3 exempts inactive controls).
 */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  // Text pairs (4.5:1)
  {
    fg: '--ink',
    bg: '--canvas',
    kind: 'text',
    usage: 'Primary text and unread senders on the pane',
  },
  { fg: '--ink', bg: '--shell', kind: 'text', usage: 'Sidebar labels on the shell' },
  { fg: '--ink', bg: '--paper', kind: 'text', usage: 'Text on cards, dialogs, menus and toasts' },
  {
    fg: '--ink',
    bg: '--float',
    kind: 'text',
    usage: 'Text on menus, popovers, tooltips, toasts, dialogs and the palette',
  },
  {
    fg: '--ink',
    bg: '--raised',
    kind: 'text',
    usage: 'Text on quiet fills: chips and attachments',
  },
  { fg: '--ink', bg: '--sunken', kind: 'text', usage: 'Text in fields and keycaps' },
  {
    fg: '--ink',
    bg: '--keycap',
    over: '--paper',
    kind: 'text',
    usage: 'Keycap labels on a hovered or active key',
  },
  { fg: '--ink', bg: '--selection', kind: 'text', usage: 'Selected text' },
  {
    fg: '--ink-2',
    bg: '--canvas',
    kind: 'text',
    usage: 'Read senders, subjects and unread summaries on the pane',
  },
  { fg: '--ink-2', bg: '--shell', kind: 'text', usage: 'Secondary text on the shell' },
  { fg: '--ink-2', bg: '--raised', kind: 'text', usage: 'Secondary text on quiet fills' },
  {
    fg: '--ink-2',
    bg: '--float',
    kind: 'text',
    usage: 'Secondary text on menus, popovers, dialogs and the palette',
  },
  {
    fg: '--ink-2',
    bg: '--hover',
    over: '--float',
    kind: 'text',
    usage: 'Secondary text on a hovered row inside a floating surface',
  },
  {
    fg: '--ink-2',
    bg: '--puck',
    over: '--float',
    kind: 'text',
    usage: 'Secondary text on the cursor row inside a floating surface',
  },
  {
    fg: '--dim',
    bg: '--canvas',
    kind: 'text',
    usage: 'Metadata, timestamps, read summaries and placeholders on the pane',
  },
  { fg: '--dim', bg: '--shell', kind: 'text', usage: 'Metadata and counts on the shell' },
  { fg: '--dim', bg: '--paper', kind: 'text', usage: 'Metadata on cards and menus' },
  { fg: '--dim', bg: '--raised', kind: 'text', usage: 'Metadata on quiet fills' },
  { fg: '--dim', bg: '--sunken', kind: 'text', usage: 'Placeholders in fields' },
  { fg: '--dim', bg: '--keycap', over: '--paper', kind: 'text', usage: 'Keycap labels' },
  {
    fg: '--dim',
    bg: '--accent-wash',
    over: '--canvas',
    kind: 'text',
    usage: 'Metadata on a bulk-picked row',
  },
  {
    fg: '--dim',
    bg: '--puck',
    over: '--canvas',
    kind: 'text',
    usage: 'Metadata on the keyboard cursor row',
  },
  {
    fg: '--dim',
    bg: '--puck',
    over: '--shell',
    kind: 'text',
    usage: 'Sidebar count on the selected sidebar item',
  },
  {
    fg: '--dim',
    bg: '--hover',
    over: '--canvas',
    kind: 'text',
    usage: 'Metadata on a hovered row',
  },
  {
    fg: '--dim',
    bg: '--today-tint',
    over: '--canvas',
    kind: 'text',
    usage: 'Text in the calendar today column',
  },
  {
    fg: '--dim-on-float',
    bg: '--float',
    kind: 'text',
    usage: 'Metadata on menus, popovers, dialogs, the palette and sheets',
  },
  {
    fg: '--dim-on-float',
    bg: '--hover',
    over: '--float',
    kind: 'text',
    usage: 'Metadata on a hovered row inside a floating surface',
  },
  {
    fg: '--dim-on-float',
    bg: '--puck',
    over: '--float',
    kind: 'text',
    usage: 'Metadata on the cursor row inside a floating surface',
  },
  { fg: '--keycap-ink', bg: '--keycap', over: '--paper', kind: 'text', usage: 'Keycap letter' },
  { fg: '--accent', bg: '--canvas', kind: 'text', usage: 'Links and accent text on the pane' },
  { fg: '--accent', bg: '--shell', kind: 'text', usage: 'Accent text on the shell' },
  {
    fg: '--accent-ink',
    bg: '--accent',
    kind: 'text',
    usage: 'Filled button label and today date badge',
  },
  { fg: '--fill-ink', bg: '--hill', kind: 'text', usage: 'Done commit chip and success fills' },
  { fg: '--fill-ink', bg: '--dusk', kind: 'text', usage: 'Later commit chip' },
  { fg: '--fill-ink', bg: '--stamp', kind: 'text', usage: 'Trash and danger fills' },
  {
    fg: '--fill-ink',
    bg: '--hill',
    over: '--paper',
    bgMixPercent: 70,
    kind: 'text',
    modes: ['night'],
    usage: 'Dark swipe underlay for Done (70% over paper)',
  },
  {
    fg: '--fill-ink',
    bg: '--dusk',
    over: '--paper',
    bgMixPercent: 70,
    kind: 'text',
    modes: ['night'],
    usage: 'Dark swipe underlay for Later (70% over paper)',
  },
  {
    fg: '--fill-ink',
    bg: '--accent',
    over: '--paper',
    bgMixPercent: 70,
    kind: 'text',
    modes: ['night'],
    usage: 'Dark swipe underlay in accent (70% over paper)',
  },
  {
    fg: '--stamp-ink',
    bg: '--stamp-tint',
    over: '--canvas',
    kind: 'text',
    usage: 'Overdue chips: red text on stamp tint',
  },
  {
    fg: '--stamp-ink',
    bg: '--canvas',
    kind: 'text',
    usage: 'Red text and failure icons on the pane',
  },

  // Non-text pairs (3:1)
  {
    fg: '--faint',
    bg: '--canvas',
    kind: 'nontext',
    usage: 'Disabled icons and dividers on the pane',
  },
  {
    fg: '--control-edge',
    bg: '--canvas',
    kind: 'nontext',
    usage: 'Checkbox, radio and switch-off edges on the pane',
  },
  {
    fg: '--control-edge',
    bg: '--paper',
    kind: 'nontext',
    usage: 'Checkbox, radio and switch-off edges on cards and dialogs',
  },
  {
    fg: '--control-edge',
    bg: '--float',
    kind: 'nontext',
    usage: 'Checkbox, radio and switch-off edges on floating surfaces',
  },
  {
    fg: '--accent',
    bg: '--canvas',
    kind: 'nontext',
    usage: 'Focus ring and cursor bar on the pane',
  },
  { fg: '--accent', bg: '--shell', kind: 'nontext', usage: 'Focus ring on sidebar items' },
  {
    fg: '--accent',
    bg: '--paper',
    kind: 'nontext',
    usage: 'Focus ring inside cards, menus and dialogs',
  },
  {
    fg: '--accent',
    bg: '--float',
    kind: 'nontext',
    usage: 'Focus ring inside menus, popovers and dialogs',
  },
  {
    fg: '--hill',
    bg: '--paper',
    kind: 'nontext',
    usage: 'Done commit edge on the focus letter or reader',
  },
  {
    fg: '--dusk',
    bg: '--paper',
    kind: 'nontext',
    usage: 'Later commit edge and paused sync segments',
  },
  {
    fg: '--stamp',
    bg: '--canvas',
    kind: 'nontext',
    usage: 'Recording meter, calendar now-line and failed segments',
  },
];

type Rgba = readonly [number, number, number, number];
type Rgb = readonly [number, number, number];

type TokenDefault =
  | HexColour
  | { readonly alias: ColourToken }
  | {
      readonly mix: ColourToken | HexColour;
      readonly percent: number;
      readonly solidOver?: ColourToken;
    };

type DefaultTable = Readonly<Record<ColourToken, TokenDefault>>;

/** Paper's light defaults (DESIGN.md §4.1, `ui/tokens.json`). */
const LIGHT_DEFAULTS: DefaultTable = {
  '--shell': '#f5f5f6',
  '--canvas': '#ffffff',
  '--paper': '#ffffff',
  '--float': '#ffffff',
  '--raised': '#f6f6f7',
  '--sunken': '#efeff1',
  '--keycap': '#efeff1',
  '--keycap-ink': { alias: '--dim' },
  '--ink': '#1d1e21',
  '--ink-2': '#46484d',
  '--dim': '#63666c',
  '--dim-on-float': { alias: '--dim' },
  '--dim-inactive': { alias: '--dim' },
  '--faint': '#8f9298',
  '--line': { mix: '--ink', percent: 9 },
  '--line-strong': { mix: '--ink', percent: 14 },
  '--control-edge': { mix: '--ink', percent: 48 },
  '--accent': '#0b5394',
  '--accent-ink': '#ffffff',
  '--accent-wash': { mix: '--accent', percent: 8 },
  '--hill': '#2f6f2a',
  '--dusk': '#3e5878',
  '--stamp': '#c4302b',
  '--stamp-ink': '#a3221e',
  '--stamp-tint': { mix: '--stamp', percent: 8 },
  '--fill-ink': '#ffffff',
  '--hover': { mix: '--ink', percent: 4 },
  '--press': { mix: '--ink', percent: 8 },
  '--puck': { mix: '--ink', percent: 6 },
  '--today-tint': { mix: '--accent', percent: 4 },
  '--selection': { mix: '--accent', percent: 18, solidOver: '--canvas' },
  '--scrim': { mix: '--ink', percent: 18 },
  '--shadow-ink': '#1d1e21',
  '--sheen': '#00000000',
};

/** Paper's night defaults (DESIGN.md §4.1, `ui/tokens.json`). */
const NIGHT_DEFAULTS: DefaultTable = {
  '--shell': '#121314',
  '--canvas': '#191a1c',
  '--paper': '#242528',
  '--float': { mix: '--ink', percent: 8, solidOver: '--paper' },
  '--raised': '#2b2c30',
  '--sunken': '#0e0f10',
  '--keycap': { mix: '--ink', percent: 8 },
  '--keycap-ink': { alias: '--ink-2' },
  '--ink': '#ececed',
  '--ink-2': '#c4c5c9',
  '--dim': '#9a9da4',
  '--dim-on-float': { alias: '--ink-2' },
  '--dim-inactive': { alias: '--dim' },
  '--faint': '#6f7278',
  '--line': { mix: '--ink', percent: 8 },
  '--line-strong': { mix: '--ink', percent: 12 },
  '--control-edge': { mix: '--ink', percent: 40 },
  '--accent': '#88aee0',
  '--accent-ink': '#08111a',
  '--accent-wash': { mix: '--accent', percent: 12 },
  '--hill': '#86b86a',
  '--dusk': '#8fa9cc',
  '--stamp': '#ff7a6e',
  '--stamp-ink': '#ff8d82',
  '--stamp-tint': { mix: '--stamp', percent: 12 },
  '--fill-ink': '#08111a',
  '--hover': { mix: '--ink', percent: 5 },
  '--press': { mix: '--ink', percent: 10 },
  '--puck': { mix: '--ink', percent: 8 },
  '--today-tint': { mix: '--accent', percent: 6 },
  '--selection': { mix: '--accent', percent: 30, solidOver: '--canvas' },
  '--scrim': { mix: '#000000', percent: 50 },
  '--shadow-ink': '#000000',
  '--sheen': { mix: '#ffffff', percent: 4 },
};

const MODE_DEFAULTS: Readonly<Record<ThemeMode, DefaultTable>> = {
  light: LIGHT_DEFAULTS,
  night: NIGHT_DEFAULTS,
};

/** Parses `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` into `[r, g, b, a]` floats in `0..1`. */
export function parseHexRgba(hex: string): Rgba {
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  if (!match) {
    throw new Error(`Invalid hex colour: ${hex}`);
  }
  const raw = match[1];
  const digits = raw.length <= 4 ? [...raw].map(ch => ch + ch).join('') : raw;
  const r = parseInt(digits.slice(0, 2), 16) / 255;
  const g = parseInt(digits.slice(2, 4), 16) / 255;
  const b = parseInt(digits.slice(4, 6), 16) / 255;
  const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance for an opaque sRGB triple in `0..1`. */
export function relativeLuminance(rgb: Rgb): number {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two opaque sRGB triples in `0..1`. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Source-over compositing in gamma-encoded sRGB, matching browser painting and `design/color.mjs`. */
function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    alpha * fg[0] + (1 - alpha) * bg[0],
    alpha * fg[1] + (1 - alpha) * bg[1],
    alpha * fg[2] + (1 - alpha) * bg[2],
  ];
}

function rgbOf(rgba: Rgba): Rgb {
  return [rgba[0], rgba[1], rgba[2]];
}

function resolveToken(
  token: ColourToken,
  overrides: ThemeColours,
  defaults: DefaultTable,
  cache: Map<ColourToken, Rgba>,
): Rgba {
  const cached = cache.get(token);
  if (cached) {
    return cached;
  }
  const override = overrides[token];
  if (override !== undefined) {
    const parsed = parseHexRgba(override);
    cache.set(token, parsed);
    return parsed;
  }
  const def = defaults[token];
  let resolved: Rgba;
  if (typeof def === 'string') {
    resolved = parseHexRgba(def);
  } else if ('alias' in def) {
    resolved = resolveToken(def.alias, overrides, defaults, cache);
  } else {
    const base = def.mix.startsWith('#')
      ? parseHexRgba(def.mix)
      : resolveToken(def.mix as ColourToken, overrides, defaults, cache);
    const alpha = (def.percent / 100) * base[3];
    if (def.solidOver) {
      const under = resolveToken(def.solidOver, overrides, defaults, cache);
      const mixed = compositeOver(rgbOf(base), alpha, rgbOf(under));
      resolved = [mixed[0], mixed[1], mixed[2], 1];
    } else {
      resolved = [base[0], base[1], base[2], alpha];
    }
  }
  cache.set(token, resolved);
  return resolved;
}

function toOpaque(rgba: Rgba, under: Rgb): Rgb {
  return rgba[3] >= 1 ? rgbOf(rgba) : compositeOver(rgbOf(rgba), rgba[3], under);
}

function formatFailureReason(failure: Omit<ContrastFailure, 'reason'>): string {
  const modeLabel = failure.mode === 'light' ? 'Light' : 'Night';
  const kindLabel = failure.kind === 'text' ? 'text' : 'non-text';
  const surface = failure.over ? `${failure.bg} over ${failure.over}` : failure.bg;
  return `${modeLabel}: ${failure.fg} on ${surface} has ${failure.ratio.toFixed(2)}:1 contrast (needs at least ${failure.minimum}:1 for ${kindLabel} — ${failure.usage}).`;
}

function checkMode(mode: ThemeMode, overrides: ThemeColours): ContrastFailure[] {
  const defaults = MODE_DEFAULTS[mode];
  const cache = new Map<ColourToken, Rgba>();
  const fallbackBase: Rgb = mode === 'light' ? [1, 1, 1] : [0, 0, 0];
  const failures: ContrastFailure[] = [];

  for (const pair of CONTRAST_PAIRS) {
    if (pair.modes && !pair.modes.includes(mode)) {
      continue;
    }
    const baseUnder = pair.over
      ? toOpaque(resolveToken(pair.over, overrides, defaults, cache), fallbackBase)
      : toOpaque(resolveToken('--canvas', overrides, defaults, cache), fallbackBase);
    const rawBg = resolveToken(pair.bg, overrides, defaults, cache);
    const bgRgb =
      pair.bgMixPercent !== undefined
        ? compositeOver(rgbOf(rawBg), (pair.bgMixPercent / 100) * rawBg[3], baseUnder)
        : toOpaque(rawBg, baseUnder);
    const rawFg = resolveToken(pair.fg, overrides, defaults, cache);
    const fgRgb = toOpaque(rawFg, bgRgb);
    const ratio = contrastRatio(fgRgb, bgRgb);
    const minimum = CONTRAST_MINIMUMS[pair.kind];
    if (ratio < minimum) {
      const base = {
        mode,
        kind: pair.kind,
        fg: pair.fg,
        bg: pair.bg,
        ...(pair.over ? { over: pair.over } : {}),
        ratio,
        minimum,
        usage: pair.usage,
      };
      failures.push({ ...base, reason: formatFailureReason(base) });
    }
  }
  return failures;
}

/** Checks a schema-valid theme block against Paper's WCAG 2.x contrast minimums in light and night. */
export function checkThemeContrast(theme: ThemeBlock): ThemeCheckResult {
  const failures = [...checkMode('light', theme.light), ...checkMode('night', theme.night)];
  return {
    ok: failures.length === 0,
    failures,
    reasons: failures.map(f => f.reason),
  };
}
