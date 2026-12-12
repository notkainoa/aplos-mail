/**
 * The sidebar's places (DESIGN 7.1) as plain data: which rows exist, in which group, with which icon and registry
 * command, and how a place maps to a screen. No React here, so the grouping is testable on its own.
 */
import type { CountsBlock } from '../data';
import type { RecordCounts } from '../data/records';
import type { SettingRoute, SettingSection } from '../commands';
import type { CommandId, IconName } from '../ui/props';
import type { Screen } from './index';

/**
 * A sidebar row. Newsletters, Receipts and records and Everything else are views of the records in those sections
 * (RETHINK Part 2); Calendar is out of the default version, so no group shows it; Help opens Settings at its
 * "Help & about" section (`placeRoute`).
 */
export type PlaceId =
  | 'search'
  | 'home'
  | 'later'
  | 'newsletters'
  | 'records'
  | 'everythingElse'
  | 'calendar'
  | 'all'
  | 'done'
  | 'drafts'
  | 'sent'
  | 'spam'
  | 'trash'
  | 'settings'
  | 'help';

/** One row's fixed facts. */
export interface Place {
  readonly id: PlaceId;
  readonly label: string;
  readonly icon: IconName;
  /** The registry command that opens it (and gives its keycap); absent for a place with no command yet. */
  readonly commandId?: CommandId;
  /** Second tooltip line. */
  readonly tooltip?: string;
}

/** Done's tooltip line (DESIGN 7.4). */
export const DONE_TOOLTIP = 'Mail you finished. Press H to move one back to Home.';

const PLACES: Readonly<Record<PlaceId, Place>> = {
  search: { id: 'search', label: 'Search', icon: 'search', commandId: 'nav.search' },
  home: { id: 'home', label: 'Home', icon: 'home', commandId: 'nav.home' },
  later: { id: 'later', label: 'Later', icon: 'clock', commandId: 'nav.later' },
  newsletters: { id: 'newsletters', label: 'Newsletters', icon: 'file-text' },
  records: { id: 'records', label: 'Receipts and records', icon: 'file-archive' },
  everythingElse: { id: 'everythingElse', label: 'Everything else', icon: 'more' },
  calendar: { id: 'calendar', label: 'Calendar', icon: 'calendar', commandId: 'nav.calendar' },
  all: { id: 'all', label: 'All mail', icon: 'tray', commandId: 'nav.allMail' },
  done: {
    id: 'done',
    label: 'Done',
    icon: 'check-circle',
    commandId: 'nav.done',
    tooltip: DONE_TOOLTIP,
  },
  drafts: { id: 'drafts', label: 'Drafts', icon: 'file', commandId: 'nav.drafts' },
  sent: { id: 'sent', label: 'Sent', icon: 'send', commandId: 'nav.sent' },
  spam: { id: 'spam', label: 'Spam', icon: 'spam', commandId: 'nav.spam' },
  trash: { id: 'trash', label: 'Trash', icon: 'trash', commandId: 'nav.trash' },
  settings: { id: 'settings', label: 'Settings', icon: 'settings', commandId: 'app.settings' },
  help: { id: 'help', label: 'Help', icon: 'help', commandId: 'app.shortcuts' },
};

/** The first group, which carries no label: Search, Home (or Inbox without AI), Later and the record sections Home never shows. */
export const TOP_PLACES: readonly Place[] = [
  'search',
  'home',
  'later',
  'newsletters',
  'records',
  'everythingElse',
].map(id => PLACES[id as PlaceId]);

/** Top sidebar places with the primary item labelled "Inbox" when AI sorting is inactive. */
export function topPlaces(aiActive = true): readonly Place[] {
  if (aiActive) return TOP_PLACES;
  return TOP_PLACES.map(place => (place.id === 'home' ? { ...place, label: 'Inbox' } : place));
}

/** The "Mail" group, in DESIGN 7.1's order. */
export const MAIL_PLACES: readonly Place[] = ['all', 'done', 'drafts', 'sent', 'spam', 'trash'].map(
  id => PLACES[id as PlaceId],
);

/** The footer rows under the status slot. */
export const FOOTER_PLACES: readonly Place[] = ['settings', 'help'].map(
  id => PLACES[id as PlaceId],
);

/** Every place with a nav command: the sidebar's, plus Calendar, which left the sidebar but keeps View → Calendar. */
export const ALL_PLACES: readonly Place[] = [
  ...TOP_PLACES,
  ...MAIL_PLACES,
  ...FOOTER_PLACES,
  PLACES.calendar,
];

/** The Settings route a place opens instead of a plain screen, when it has one (Help → "Help & about"). */
export function placeRoute(id: PlaceId): SettingRoute | null {
  return id === 'help' ? 'settings/help' : null;
}

/** The screen a place opens. Help's screen is `settings`; `placeRoute` selects the section. */
export function placeScreen(id: PlaceId): Screen {
  return id === 'help' ? 'settings' : id;
}

/** The place a screen belongs to, or null when no row stands for it (the reader, a panel, a placeholder). */
export function screenPlace(screen: Screen): PlaceId | null {
  return typeof screen === 'string' ? screen : null;
}

/**
 * While the reader is open the place it was opened from (Home, Search, Later, a list) stays marked, quietly, so the sidebar
 * still says where you are; the walk through Home's one-by-one view counts as Home. Null when nothing recorded where from.
 */
export function originPlace(screen: Screen, from: Screen | null): PlaceId | null {
  if (typeof screen === 'string' || screen.panel || screen.label !== 'thread' || from === null)
    return null;
  if (typeof from !== 'string' && !from.panel && from.label === 'one by one') return 'home';
  return screenPlace(from);
}

/** The one place that is current: Help while Settings shows its Help section, so Settings and Help never both mark. */
export function currentPlace(screen: Screen, section: SettingSection | null): PlaceId | null {
  if (screen === 'settings' && section === 'help') return 'help';
  return screenPlace(screen);
}

/** A place by id; throws on an unknown id, which would be a bug in this file. */
export function placeById(id: string): Place {
  const place = PLACES[id as PlaceId];
  if (!place) throw new Error(`unknown place ${id}`);
  return place;
}

/** The words for a screen: the places' labels, or the placeholder's own label. */
export function screenLabel(screen: Screen): string {
  return typeof screen === 'string' ? PLACES[screen].label : screen.label;
}

/**
 * Row counts (DESIGN 7.1, RETHINK Part 2): Home is the records in Needs you, Later what has come due, Drafts the drafts,
 * Everything else its unread records. Hidden during first sync; zero shows nothing.
 */
export function placeCounts(
  counts: CountsBlock,
  records: RecordCounts,
  hidden: boolean,
): Readonly<Partial<Record<PlaceId, number>>> {
  if (hidden) return {};
  const out: Partial<Record<PlaceId, number>> = {};
  if (records.needsYou > 0) out.home = records.needsYou;
  if (records.everythingElse > 0) out.everythingElse = records.everythingElse;
  if (counts.laterDue > 0) out.later = counts.laterDue;
  if (counts.drafts > 0) out.drafts = counts.drafts;
  return out;
}
