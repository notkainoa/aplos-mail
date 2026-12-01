/**
 * The type surface of the small Paper kit a panel gets (RETHINK.md Part 3 item 26): rows, lists, buttons, key hints and
 * the theme's colour tokens. Types only; the kit itself is another track. It is framework-neutral: each part is a
 * factory that returns a handle on a plain DOM element, so a panel in any framework (or none) can mount it. Sizes, type
 * and motion are the kit's, never the panel's, so a custom panel still looks like Aplos (item 4).
 */

/** Paper's named colour tokens (DESIGN.md §4.1). A theme file sets only these (item 18). */
export const PAPER_COLOR_TOKENS = [
  '--shell',
  '--canvas',
  '--paper',
  '--raised',
  '--sunken',
  '--float',
  '--ink',
  '--ink-2',
  '--dim',
  '--dim-inactive',
  '--dim-on-float',
  '--faint',
  '--line',
  '--line-strong',
  '--control-edge',
  '--hover',
  '--press',
  '--accent',
  '--accent-ink',
  '--accent-wash',
  '--fill-ink',
  '--keycap',
  '--keycap-ink',
  '--stamp',
  '--stamp-ink',
  '--stamp-tint',
  '--today-tint',
  '--scrim',
  '--shadow-ink',
  '--sheen',
  '--puck',
  '--hill',
  '--dusk',
] as const;
export type PaperColorToken = (typeof PAPER_COLOR_TOKENS)[number];

export type ThemeScheme = 'light' | 'night';

/** The theme the core hands a panel: every token's CSS colour for the scheme showing now. */
export interface ThemeTokens {
  readonly scheme: ThemeScheme;
  readonly colors: Readonly<Record<PaperColorToken, string>>;
}

/** Settings → General density (DESIGN.md §4.4); the kit picks the row height (roomy 48, comfortable 40, compact 34). */
export type Density = 'roomy' | 'comfortable' | 'compact';

/** A chord in the keys file's syntax, e.g. "e", "shift+r", "alt+ArrowDown". */
export type ChordText = string;

/** A mounted kit part. `update` takes a partial set of props; nothing animates layout (DESIGN.md §5 rule 7). */
export interface KitHandle<P> {
  readonly element: HTMLElement;
  update(props: Partial<P>): void;
  destroy(): void;
}

/** A key hint: the keycap, plus the label in a tooltip. Hover never reveals one inline (DESIGN.md §5 rule 17). */
export interface KeyHintProps {
  readonly keys: readonly ChordText[];
  readonly label?: string;
}

export type ButtonVariant = 'primary' | 'plain' | 'quiet';

export interface ButtonProps {
  readonly label: string;
  readonly variant?: ButtonVariant;
  /** The main action always shows its key (DESIGN.md §8 Discoverability). */
  readonly keyHint?: KeyHintProps;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

/**
 * One list row, fixed height per density: sender, subject with the muted short version after it, date. Unread is
 * weight alone. A refused change shows its plain reason and Retry in the row (DESIGN.md §5 rule 11).
 */
export interface RowProps {
  readonly id: string;
  readonly primary: string;
  readonly secondary?: string;
  readonly muted?: string;
  /** Shown in the date column, which hover actions overlay. */
  readonly meta?: string;
  readonly unread?: boolean;
  readonly focused?: boolean;
  readonly error?: RowError;
  readonly onOpen?: () => void;
}

export interface RowError {
  readonly reason: string;
  readonly onRetry: () => void;
}

/** A virtualised list of fixed-height rows (DESIGN.md §5 rule 14). Focus moves with state, in the same event (rule 2). */
export interface ListProps<T> {
  readonly items: readonly T[];
  readonly key: (item: T) => string;
  readonly row: (item: T) => RowProps;
  readonly density: Density;
  readonly focusIndex: number;
  /** A section label above the list; it stays in place, showing 0, while `hold` is on (rule 6). */
  readonly label?: string;
  readonly onFocusChange?: (index: number) => void;
}

/** What the kit exports to a panel. */
export interface PaperKit {
  row(props: RowProps): KitHandle<RowProps>;
  list<T>(props: ListProps<T>): KitHandle<ListProps<T>>;
  button(props: ButtonProps): KitHandle<ButtonProps>;
  keyHint(props: KeyHintProps): KitHandle<KeyHintProps>;
  /** Sets every token as a CSS custom property on `root` (the panel's document element by default). */
  applyTheme(theme: ThemeTokens, root?: HTMLElement): void;
}
