/**
 * Settings blocks (RETHINK.md Part 3 items 11, 12, 15 to 28): small JSON files in Aplos's data folder that run no
 * code. Each kind has a published JSON Schema beside this file (`schemas/<kind>.schema.json`) that matches these types.
 * A block's name is its file name without `.json`; it is not written inside the file. Panels are code, not settings:
 * their manifest waits on the speed experiment (Part 3 item 30) and is not defined here.
 */
import type { Job } from '../ai/jobs';
import type { Treatment } from '../ai/record';

/** One value, or a list meaning "any of these". */
export type OneOrMore<T> = T | readonly T[];

/** Mail by age, in whole days from now. */
export interface DateMatch {
  newerThanDays?: number;
  olderThanDays?: number;
}

/**
 * Which mail (item 12): the fixed fields plus an optional topic. Every field given must hold; an empty match is all
 * mail. With AI off a topic is ignored and the fixed fields alone decide.
 */
export interface Match {
  job?: OneOrMore<Job>;
  /** A kind of machine mail, such as one shop's shipping notices: "shipping". */
  kind?: OneOrMore<string>;
  /** An address (`news@shop.example`) or a whole domain (`shop.example`). */
  sender?: OneOrMore<string>;
  /** The account's address. */
  account?: OneOrMore<string>;
  label?: OneOrMore<string>;
  date?: DateMatch;
  /** Whether you have written to the sender. */
  writtenTo?: boolean;
  /** You sent the last email and nobody has answered (`reply_status = 'awaitingReply'`). */
  awaitingReply?: boolean;
  /** A few plain words, such as "my kid's soccer team". */
  topic?: string;
}

/** Fields every block file may carry: `$schema` lets an editor find the schema. */
export interface BlockBase {
  $schema?: string;
}

/** A place mail appears (item 12). */
export interface SectionBlock extends BlockBase {
  /** The heading shown on Home; the file name when absent. */
  title?: string;
  match: Match;
}

/** How much of the mail you see (item 16). A brief names, in plain words, the facts it must show. */
export type TreatmentBlock = BriefTreatment | PlainTreatment;

export interface BriefTreatment extends BlockBase {
  match: Match;
  shape: Extract<Treatment, 'brief'>;
  /** Plain-word fact names, such as "arrival date"; copied exactly, or the email is not shortened. */
  facts: readonly string[];
}

export interface PlainTreatment extends BlockBase {
  match: Match;
  shape: Exclude<Treatment, 'brief'>;
}

/** Undoable actions only (item 17): sending, forwarding and deleting are never allowed in a rule. */
export type RuleAction =
  | { do: 'archive' }
  | { do: 'label'; label: string }
  | { do: 'markRead' }
  | { do: 'snooze'; days: number }
  | { do: 'pin' }
  | { do: 'notify' };

export type RuleActionName = RuleAction['do'];

/** "When mail like this arrives, do this." Every matching rule runs (item 25). */
export interface RuleBlock extends BlockBase {
  match: Match;
  actions: readonly RuleAction[];
}

/** Paper's named colour tokens (DESIGN.md §4.1, `apps/desktop/src/renderer/ui/tokens.json`). */
export type ColourToken =
  | '--shell'
  | '--canvas'
  | '--paper'
  | '--float'
  | '--raised'
  | '--sunken'
  | '--keycap'
  | '--keycap-ink'
  | '--ink'
  | '--ink-2'
  | '--dim'
  | '--dim-on-float'
  | '--dim-inactive'
  | '--faint'
  | '--line'
  | '--line-strong'
  | '--control-edge'
  | '--accent'
  | '--accent-ink'
  | '--accent-wash'
  | '--hill'
  | '--dusk'
  | '--stamp'
  | '--stamp-ink'
  | '--stamp-tint'
  | '--fill-ink'
  | '--hover'
  | '--press'
  | '--puck'
  | '--today-tint'
  | '--selection'
  | '--scrim'
  | '--shadow-ink'
  | '--sheen';

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`. */
export type HexColour = `#${string}`;

/** A token left out keeps our default. */
export type ThemeColours = Partial<Record<ColourToken, HexColour>>;

/** Colour tokens only, for light and night (item 18): layout, type, sizes, spacing, corners and motion cannot change. */
export interface ThemeBlock extends BlockBase {
  light: ThemeColours;
  night: ThemeColours;
}

/** The command registry's contexts (DESIGN.md §8, `ContextName` in apps/desktop/src/renderer/commands/types.ts). */
export type KeyContext =
  | 'global'
  | 'search'
  | 'list'
  | 'home'
  | 'oneByOne'
  | 'done'
  | 'reader'
  | 'compose'
  | 'ask'
  | 'calendar'
  | 'palette'
  | 'menu'
  | 'datePicker'
  | 'dialog'
  | 'sheet'
  | 'lowImportance'
  | 'onboarding'
  | 'firstSync'
  | 'drill'
  | 'settings';

/**
 * The registry's chord form: modifiers `ctrl+`, `alt+`, `shift+`, `meta+` then one key, such as `e`, `meta+k`,
 * `ArrowDown`. A `hold ` prefix binds holding the key instead of tapping it (`hold r` dictates a reply), so a tap and a
 * hold of the same key are two bindings.
 */
export type KeyChord = string;

/** A registry command id, such as `mail.done`: the core's, or one a panel declares. */
export type CommandName = string;

/** Context -> key -> command (item 19). One key runs one command; Esc and ⌘K can never be unbound. */
export interface KeysBlock extends BlockBase {
  bindings: Partial<Record<KeyContext, Readonly<Record<KeyChord, CommandName>>>>;
}

/** The order of sections on Home (item 23): section names, first match wins. */
export interface HomeOrder extends BlockBase {
  sections: readonly string[];
}

/** The settings kinds, each with a folder and a schema. */
export type SettingsBlockKind = 'section' | 'treatment' | 'rule' | 'theme' | 'keys';

/** Every kind of block that lives in a folder; panels are code (item 11). */
export type BlockKind = SettingsBlockKind | 'panel';

export interface BlockBodies {
  section: SectionBlock;
  treatment: TreatmentBlock;
  rule: RuleBlock;
  theme: ThemeBlock;
  keys: KeysBlock;
  home: HomeOrder;
}

/** Every file kind with a schema: the settings kinds plus the `home` order file. */
export type BlockFileKind = keyof BlockBodies;

/** One parsed file, named by its file name (the `home` file is named `home`). */
export type BlockFile = {
  [K in BlockFileKind]: { kind: K; name: string; block: BlockBodies[K] };
}[BlockFileKind];
