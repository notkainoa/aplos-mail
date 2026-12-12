import type { Event } from '@aplos/contract';
import type { PanelInvite, RsvpAnswer } from '@aplos/contract/panels/protocol';
import type { AttachmentFiles, StorePort, StoreReader } from '../store/port';
import { isIcsAttachment, MAX_ICS_BYTES, parseIcsInvite, type IcsInvite } from './ics';
import { eventFromRow, type CalRow, type EvtRow } from './project';

/**
 * Lazy, local-only mail-to-event invite linking: inspects only attachments already cached locally (`state = 'present'`
 * with a path in `AttachmentFiles`), extracts `UID` + `METHOD` via `ics.ts`, and looks up the matching stored calendar
 * event by `(calendar_id, ical_uid)`. Never triggers a provider/network fetch.
 */

export type CalendarRsvp = 'accepted' | 'tentative' | 'declined';

const TO_CALENDAR: Readonly<Record<RsvpAnswer, CalendarRsvp>> = {
  yes: 'accepted',
  maybe: 'tentative',
  no: 'declined',
};

const FROM_CALENDAR: Readonly<Record<string, RsvpAnswer>> = {
  accepted: 'yes',
  tentative: 'maybe',
  declined: 'no',
};

/** iTIP methods that represent a response, broadcast publish, or scheduling chatter rather than an invitation/cancellation. */
const NON_INVITE_METHODS = new Set(['PUBLISH', 'REPLY', 'COUNTER', 'DECLINECOUNTER', 'REFRESH']);

/** Maximum local `.ics` attachment reads per conversation when resolving its invitation. */
export const MAX_ICS_PER_THREAD = 8;
/** Maximum total local `.ics` attachment reads across one `Record/home` batch. */
export const MAX_ICS_PER_PAGE = 64;

const EMPTY_HIDDEN = new Set<string>();

export function toCalendarRsvp(answer: RsvpAnswer): CalendarRsvp {
  return TO_CALENDAR[answer];
}

export function fromCalendarRsvp(response: string | undefined): RsvpAnswer | undefined {
  return response ? FROM_CALENDAR[response] : undefined;
}

export interface InviteServices {
  readonly store: StorePort;
  readonly attachmentFiles?: AttachmentFiles;
}

export interface LinkedInvite {
  readonly uid: string;
  readonly method?: string;
  readonly eventId: string;
  readonly accountId: string;
  readonly calendarRemoteId: string;
  readonly remoteId: string;
  readonly recurrenceId?: string;
  readonly etag?: string;
  readonly readOnly: boolean;
  readonly cancelled: boolean;
  readonly event: Event;
  readonly panel: PanelInvite;
}

interface AttachmentCandidate {
  [k: string]: string | number | null;
  thread_id: number;
  mime: string | null;
  name: string | null;
  path: string;
}

interface MatchedEventRow {
  [k: string]: string | number | null;
  id: number;
  calendar_id: number;
  remote_id: string;
  recurrence_id: string;
  master_remote_id: string | null;
  status: string;
  etag: string | null;
  recurrence: string | null;
  start_utc: number | null;
  end_utc: number | null;
  all_day: number | null;
  data: string;
  cal_id: number;
  account_id: string;
  cal_remote_id: string;
  cal_name: string | null;
  cal_color: string | null;
  is_primary: number | null;
  cal_hidden: number | null;
  read_only: number | null;
  selected: number;
  time_zone: string | null;
  change_tag: string | null;
}

const MATCH_EVENT_SELECT = `SELECT e.id, e.calendar_id, e.remote_id, e.recurrence_id, e.master_remote_id, e.status, e.etag,
  e.recurrence, e.start_utc, e.end_utc, e.all_day, e.data,
  c.id AS cal_id, c.account_id, c.remote_id AS cal_remote_id, c.name AS cal_name, c.color AS cal_color,
  c.is_primary, c.hidden AS cal_hidden, c.read_only, c.selected, c.time_zone, c.change_tag
FROM events e
JOIN calendars c ON c.id = e.calendar_id
JOIN accounts a ON a.id = c.account_id AND a.status <> 'removing'`;

const MATCH_EVENT_SQL = `${MATCH_EVENT_SELECT}
WHERE c.account_id = ? AND e.ical_uid = ?
ORDER BY c.is_primary DESC, CASE WHEN e.recurrence_id = '' THEN 0 ELSE 1 END, e.id ASC
LIMIT 1`;

const MATCH_OCCURRENCE_SQL = `${MATCH_EVENT_SELECT}
WHERE c.account_id = ? AND e.ical_uid = ? AND e.recurrence_id = ?
ORDER BY c.is_primary DESC, e.id ASC
LIMIT 1`;

interface ReadBudget {
  remaining: number;
}

function usableFiles(files: AttachmentFiles | undefined): AttachmentFiles | undefined {
  // Absent host stand-ins are callable Proxy functions; real AttachmentFiles ports are objects with `.read`.
  if (!files || typeof files !== 'object' || typeof files.read !== 'function') return undefined;
  return files;
}

/** Reads local cached bytes quietly; missing or evicted files yield undefined without throwing. */
async function readLocalBytes(
  files: AttachmentFiles,
  path: string,
): Promise<Uint8Array | undefined> {
  try {
    return await files.read(path);
  } catch {
    return undefined;
  }
}

/** Reads the newest locally cached invitation ICS for a thread's candidate attachments within read caps. */
async function readInviteFromCandidates(
  files: AttachmentFiles,
  candidates: readonly AttachmentCandidate[],
  budget?: ReadBudget,
): Promise<IcsInvite | undefined> {
  let threadReads = 0;
  for (const row of candidates) {
    if (!isIcsAttachment(row.mime, row.name)) continue;
    if (threadReads >= MAX_ICS_PER_THREAD) break;
    if (budget && budget.remaining <= 0) break;
    threadReads++;
    if (budget) budget.remaining--;
    const bytes = await readLocalBytes(files, row.path);
    if (!bytes) continue;
    const parsed = parseIcsInvite(bytes);
    if (!parsed) continue;
    if (parsed.method && NON_INVITE_METHODS.has(parsed.method)) continue;
    return parsed;
  }
  return undefined;
}

const clipLine = (s: string | undefined, max: number): string | undefined => {
  if (!s) return undefined;
  const cleaned = s.replace(/[\r\n]+/g, ' ').slice(0, max);
  return cleaned || undefined;
};

function sanitizeAttendee(a: Event['attendees'][number]): Event['attendees'][number] {
  const name = clipLine(a.name, 200);
  return {
    address: (clipLine(a.address, 320) ?? '').slice(0, 320),
    ...(name ? { name } : {}),
    response: a.response,
    organizer: a.organizer,
    self: a.self,
    ...(a.optional !== undefined ? { optional: a.optional } : {}),
  };
}

function projectMatched(row: MatchedEventRow, ics: IcsInvite): LinkedInvite {
  const cal: CalRow = {
    id: row.cal_id,
    account_id: row.account_id,
    remote_id: row.cal_remote_id,
    name: row.cal_name,
    color: row.cal_color,
    is_primary: row.is_primary,
    hidden: row.cal_hidden,
    read_only: row.read_only,
    selected: row.selected,
    time_zone: row.time_zone,
    change_tag: row.change_tag,
  };
  const evt: EvtRow = {
    id: row.id,
    calendar_id: row.calendar_id,
    remote_id: row.remote_id,
    recurrence_id: row.recurrence_id,
    master_remote_id: row.master_remote_id,
    status: row.status,
    recurrence: row.recurrence,
    start_utc: row.start_utc,
    end_utc: row.end_utc,
    all_day: row.all_day,
    data: row.data,
  };
  const event = eventFromRow(cal, evt, EMPTY_HIDDEN);
  const readOnly = cal.read_only === 1;
  const cancelled = event.status === 'cancelled' || ics.method === 'CANCEL';
  const canAnswer = !readOnly && !cancelled && event.can.rsvp && event.organizer?.self !== true;
  const answer = fromCalendarRsvp(event.myResponse);
  const confLabel = clipLine(event.conference?.label, 200);
  const panel: PanelInvite = {
    title: event.title.slice(0, 1_000),
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    ...(event.location ? { location: event.location.slice(0, 2_000) } : {}),
    ...(event.conference
      ? {
          conference: {
            url: event.conference.url.slice(0, 2_000),
            ...(confLabel ? { label: confLabel } : {}),
          },
        }
      : {}),
    ...(event.organizer ? { organizer: sanitizeAttendee(event.organizer) } : {}),
    attendees: event.attendees.slice(0, 200).map(sanitizeAttendee),
    ...(answer ? { answer } : {}),
    canAnswer,
  };
  const resourceRemote = row.master_remote_id ?? row.remote_id;
  return {
    uid: ics.uid,
    ...(ics.method ? { method: ics.method } : {}),
    eventId: event.id,
    accountId: cal.account_id,
    calendarRemoteId: cal.remote_id,
    remoteId: resourceRemote,
    ...(row.recurrence_id ? { recurrenceId: row.recurrence_id } : {}),
    ...(row.etag ? { etag: row.etag } : {}),
    readOnly,
    cancelled,
    event,
    panel,
  };
}

function findEventForInvite(
  q: StoreReader,
  accountId: string,
  ics: IcsInvite,
): MatchedEventRow | undefined {
  if (ics.recurrenceId !== undefined) {
    return q.get<MatchedEventRow>(MATCH_OCCURRENCE_SQL, accountId, ics.uid, ics.recurrenceId);
  }
  return q.get<MatchedEventRow>(MATCH_EVENT_SQL, accountId, ics.uid);
}

/** Resolves one conversation's linked calendar invitation using only locally cached ICS bytes. */
export async function resolveThreadInvite(
  services: InviteServices,
  accountId: string,
  threadId: number,
): Promise<LinkedInvite | undefined> {
  const files = usableFiles(services.attachmentFiles);
  if (!files) return undefined;
  const candidates = services.store.read(q =>
    q.all<AttachmentCandidate>(
      `SELECT m.thread_id, a.mime, a.name, a.path
       FROM messages m
       JOIN accounts ac ON ac.id = m.account_id AND ac.status <> 'removing'
       JOIN attachments a ON a.message_id = m.id
       WHERE m.thread_id = ?
         AND a.state = 'present'
         AND a.path IS NOT NULL
         AND (a.size IS NULL OR a.size <= ?)
       ORDER BY m.date DESC, m.id DESC, a.id ASC`,
      threadId,
      MAX_ICS_BYTES,
    ),
  );
  if (!candidates.length) return undefined;
  const ics = await readInviteFromCandidates(files, candidates);
  if (!ics) return undefined;
  const matched = services.store.read(q => findEventForInvite(q, accountId, ics));
  return matched ? projectMatched(matched, ics) : undefined;
}

/** Batch-resolves `PanelInvite` for a page of threads (one SQL query for all cached attachments). */
export async function resolveThreadInvites(
  services: InviteServices,
  threads: readonly { threadId: number; accountId: string }[],
): Promise<Map<number, PanelInvite>> {
  const out = new Map<number, PanelInvite>();
  const files = usableFiles(services.attachmentFiles);
  if (!files || !threads.length) return out;
  const accountByThread = new Map(threads.map(t => [t.threadId, t.accountId]));
  const ids = [...accountByThread.keys()];
  const rows = services.store.read(q =>
    q.all<AttachmentCandidate>(
      `SELECT m.thread_id, a.mime, a.name, a.path
       FROM messages m
       JOIN accounts ac ON ac.id = m.account_id AND ac.status <> 'removing'
       JOIN attachments a ON a.message_id = m.id
       WHERE m.thread_id IN (SELECT value FROM json_each(?))
         AND a.state = 'present'
         AND a.path IS NOT NULL
         AND (a.size IS NULL OR a.size <= ?)
       ORDER BY m.thread_id, m.date DESC, m.id DESC, a.id ASC`,
      JSON.stringify(ids),
      MAX_ICS_BYTES,
    ),
  );
  if (!rows.length) return out;
  const byThread = new Map<number, AttachmentCandidate[]>();
  for (const row of rows) {
    if (!isIcsAttachment(row.mime, row.name)) continue;
    const list = byThread.get(row.thread_id) ?? [];
    list.push(row);
    byThread.set(row.thread_id, list);
  }
  const parsedByThread = new Map<number, IcsInvite>();
  const budget: ReadBudget = { remaining: MAX_ICS_PER_PAGE };
  for (const { threadId } of threads) {
    if (budget.remaining <= 0) break;
    if (parsedByThread.has(threadId)) continue;
    const candidates = byThread.get(threadId);
    if (!candidates) continue;
    const ics = await readInviteFromCandidates(files, candidates, budget);
    if (ics) parsedByThread.set(threadId, ics);
  }
  if (!parsedByThread.size) return out;
  services.store.read(q => {
    for (const [threadId, ics] of parsedByThread) {
      const accountId = accountByThread.get(threadId);
      if (!accountId) continue;
      const matched = findEventForInvite(q, accountId, ics);
      if (matched) out.set(threadId, projectMatched(matched, ics).panel);
    }
  });
  return out;
}
