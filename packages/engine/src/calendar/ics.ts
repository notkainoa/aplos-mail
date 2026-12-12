/**
 * Minimal, zero-dependency RFC 5545 iCalendar reader for linking invitation mail to stored calendar events: extracts
 * only the top-level `VCALENDAR` `METHOD` and the first `VEVENT`'s `UID` and canonical `RECURRENCE-ID`, ignoring
 * nested `VALARM` and non-event components. Runs only on bytes already present locally.
 */
import { parseIcalValue, parseOffsetTime, utcKey, valueKey } from './recurrence/time';
import { fromWall, isKnownZone } from './recurrence/zone';

export interface IcsInvite {
  readonly uid: string;
  readonly method?: string;
  /** Canonical occurrence key (`YYYYMMDDTHHMMSSZ`, `YYYYMMDD`, or floating `YYYYMMDDTHHMMSS`) when `RECURRENCE-ID` is present. */
  readonly recurrenceId?: string;
}

/** Upper bound on local ICS files we parse (protects memory against malformed oversized files). */
export const MAX_ICS_BYTES = 2 * 1024 * 1024;
/** Maximum component nesting depth accepted by the stack (`BEGIN` beyond this rejects the file in O(1)). */
export const MAX_ICS_DEPTH = 16;
/** Maximum unescaped `UID` length accepted from a `VEVENT`. */
export const MAX_UID_LENGTH = 2_000;

const ICS_MIMES = new Set(['text/calendar', 'application/ics']);

/** True when an attachment's declared MIME type or filename identifies an iCalendar part. */
export function isIcsAttachment(
  mime: string | null | undefined,
  name: string | null | undefined,
): boolean {
  if (typeof mime === 'string') {
    const media = mime.split(';')[0]?.trim().toLowerCase() ?? '';
    if (ICS_MIMES.has(media)) return true;
  }
  if (typeof name === 'string') return name.trim().toLowerCase().endsWith('.ics');
  return false;
}

/** Splits one unfolded content line into uppercased property name, raw parameter text, and trimmed value. */
function splitProperty(line: string): { name: string; params: string; value: string } | undefined {
  let inQuotes = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return undefined;
  const head = line.slice(0, colon);
  const semi = head.indexOf(';');
  const name = (semi === -1 ? head : head.slice(0, semi)).trim().toUpperCase();
  if (!name) return undefined;
  const params = semi === -1 ? '' : head.slice(semi + 1);
  return { name, params, value: line.slice(colon + 1).trim() };
}

/** Reads a single RFC 5545 parameter value (case-insensitive name), respecting double-quoted values. */
function readParam(paramText: string, wanted: string): string | undefined {
  if (!paramText) return undefined;
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i <= paramText.length; i++) {
    const ch = paramText[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if ((i === paramText.length || ch === ';') && !inQuotes) {
      const part = paramText.slice(start, i);
      start = i + 1;
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      if (part.slice(0, eq).trim().toUpperCase() !== wanted) continue;
      const raw = part.slice(eq + 1).trim();
      if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
        return raw.slice(1, -1);
      }
      return raw;
    }
  }
  return undefined;
}

/** Unescapes RFC 5545 §3.3.11 TEXT escape sequences (`\\`, `\,`, `\;`, `\n`, `\N`) in a single pass. */
function unescapeIcalText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

/**
 * Normalizes a `RECURRENCE-ID` property to the store's canonical `events.recurrence_id` form (`YYYYMMDDTHHMMSSZ` for
 * UTC or `TZID`-zoned times, `YYYYMMDD` for all-day dates, `YYYYMMDDTHHMMSS` for floating local times). Returns
 * `undefined` when the value or `TZID` cannot be resolved cleanly.
 */
function normalizeRecurrenceId(value: string, params: string): string | undefined {
  if (!value) return undefined;
  const parsed = parseIcalValue(value) ?? parseOffsetTime(value);
  if (!parsed) return undefined;
  const valueType = readParam(params, 'VALUE')?.toUpperCase();
  if (valueType === 'DATE' && parsed.kind !== 'date') return undefined;
  if (valueType === 'DATE-TIME' && parsed.kind === 'date') return undefined;
  const tzid = readParam(params, 'TZID');
  if (tzid && parsed.kind === 'local') {
    if (!isKnownZone(tzid)) return undefined;
    return utcKey(fromWall(parsed.wall, tzid));
  }
  return valueKey(parsed);
}

/** Decodes UTF-8 bytes or accepts text, enforcing the size cap and stripping a leading BOM. */
function decodeInput(input: string | Uint8Array): string | undefined {
  if (typeof input === 'string') {
    if (!input.length || input.length > MAX_ICS_BYTES) return undefined;
    return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  }
  if (!input.byteLength || input.byteLength > MAX_ICS_BYTES) return undefined;
  const text = new TextDecoder('utf-8').decode(input);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

interface ParseState {
  readonly stack: string[];
  method?: string;
  uid?: string;
  recurrenceId?: string;
  eventClosed: boolean;
  calendarClosed: boolean;
}

function handleBegin(state: ParseState, rawComp: string): boolean {
  const comp = rawComp.toUpperCase();
  if (!comp || state.stack.length >= MAX_ICS_DEPTH) return false;
  if (state.stack.length === 0 && comp === 'VCALENDAR') state.calendarClosed = false;
  state.stack.push(comp);
  return true;
}

function handleEnd(state: ParseState, rawComp: string): 'ok' | 'done' | 'invalid' {
  const comp = rawComp.toUpperCase();
  if (!comp || state.stack.at(-1) !== comp) return 'invalid';
  if (state.stack.length === 2 && state.stack[0] === 'VCALENDAR' && comp === 'VEVENT') {
    if (state.uid !== undefined) state.eventClosed = true;
    else state.recurrenceId = undefined;
  }
  state.stack.pop();
  if (state.stack.length === 0 && comp === 'VCALENDAR') {
    state.calendarClosed = true;
    if (state.eventClosed) return 'done';
  }
  return 'ok';
}

function handleEventProperty(
  state: ParseState,
  prop: { name: string; params: string; value: string },
): boolean {
  if (prop.name === 'UID' && state.uid === undefined) {
    const cleaned = unescapeIcalText(prop.value);
    if (!cleaned || cleaned.length > MAX_UID_LENGTH) return false;
    state.uid = cleaned;
  } else if (prop.name === 'RECURRENCE-ID' && state.recurrenceId === undefined) {
    const normalized = normalizeRecurrenceId(prop.value, prop.params);
    if (!normalized) return false;
    state.recurrenceId = normalized;
  }
  return true;
}

function isTargetEvent(state: ParseState): boolean {
  return (
    !state.eventClosed &&
    state.stack.length === 2 &&
    state.stack[0] === 'VCALENDAR' &&
    state.stack[1] === 'VEVENT'
  );
}

/**
 * Reads `UID` and optional canonical `RECURRENCE-ID` (from a properly closed direct `VEVENT` inside a properly closed
 * `VCALENDAR`) and `METHOD` (from `VCALENDAR`). Returns `undefined` when the input is empty, oversized, malformed,
 * misnested, over-deep, truncated, or contains no valid `VEVENT` `UID`.
 */
export function parseIcsInvite(input: string | Uint8Array): IcsInvite | undefined {
  const raw = decodeInput(input);
  if (raw === undefined) return undefined;
  // RFC 5545 §3.1: unfold CRLF (or LF) followed by a single SPACE or HTAB.
  const lines = raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const state: ParseState = { stack: [], eventClosed: false, calendarClosed: false };

  for (const line of lines) {
    if (!line) continue;
    const prop = splitProperty(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      if (!handleBegin(state, prop.value)) return undefined;
      continue;
    }
    if (prop.name === 'END') {
      const end = handleEnd(state, prop.value);
      if (end === 'invalid') return undefined;
      if (end === 'done') break;
      continue;
    }
    if (state.stack.length === 1 && state.stack[0] === 'VCALENDAR') {
      if (prop.name === 'METHOD' && prop.value && state.method === undefined) {
        state.method = prop.value.toUpperCase();
      }
      continue;
    }
    if (isTargetEvent(state) && !handleEventProperty(state, prop)) return undefined;
  }

  if (!state.uid || !state.eventClosed || !state.calendarClosed || state.stack.length !== 0) {
    return undefined;
  }
  return {
    uid: state.uid,
    ...(state.method ? { method: state.method } : {}),
    ...(state.recurrenceId ? { recurrenceId: state.recurrenceId } : {}),
  };
}
