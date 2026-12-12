/**
 * The small port the theme driver reads theme blocks through (RETHINK Part 3 item 26): the active theme's colours
 * for light and night, and every theme file the block loader skipped with its plain reason. The loader runs B4's
 * contrast check (`checkThemeContrast`) on each theme file as it loads, so a theme that fails reaches the renderer
 * only as a skip: it is never the active theme, so Paper runs, and the driver hands the reason to Settings.
 */
import type { PaperColorToken } from '@aplos/contract/panels/kit';

/** Every colour a theme block may set on the core: the panels' Paper tokens plus these the core alone draws with. */
export const CORE_ONLY_TOKENS = ['--selection', '--hill', '--dusk', '--puck'] as const;
export type ThemeToken = PaperColorToken | (typeof CORE_ONLY_TOKENS)[number];

export type ThemeColours = Readonly<Partial<Record<ThemeToken, string>>>;

/** One theme block's colours; a token it leaves out keeps Paper's value for that scheme. */
export interface ThemeBlockView {
  readonly name: string;
  readonly light: ThemeColours;
  readonly night: ThemeColours;
}

/** A theme file the loader skipped, with the reason Settings shows. */
export interface ThemeSkip {
  readonly name: string;
  readonly reason: string;
}

export interface ThemeBlockState {
  /** The active theme block, or none for Paper as tokens.css has it. */
  readonly theme?: ThemeBlockView;
  readonly skipped: readonly ThemeSkip[];
}

export interface ThemeBlockPort {
  read(): Promise<ThemeBlockState>;
  subscribe(onChange: (state: ThemeBlockState) => void): () => void;
}

/** The part of the blocks snapshot the port reads. */
export interface ThemeSnapshot {
  readonly theme?: ThemeBlockView;
  readonly broken: readonly {
    readonly kind: string;
    readonly name: string;
    readonly reason: string;
  }[];
}

export function themeStateOf(snapshot: ThemeSnapshot): ThemeBlockState {
  const skipped = snapshot.broken
    .filter(broken => broken.kind === 'theme')
    .map(({ name, reason }) => ({ name, reason }));
  return snapshot.theme ? { theme: snapshot.theme, skipped } : { skipped };
}

/** The port over the block loader's snapshot source (`Blocks/read` and the `Blocks/changed` frame). */
export function themeBlockPort(source: {
  read(): Promise<ThemeSnapshot>;
  subscribe(onChange: (snapshot: ThemeSnapshot) => void): () => void;
}): ThemeBlockPort {
  return {
    read: async () => themeStateOf(await source.read()),
    subscribe: onChange => source.subscribe(snapshot => onChange(themeStateOf(snapshot))),
  };
}
