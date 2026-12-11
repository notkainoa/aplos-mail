/**
 * Minimal, zero-dependency RFC 5545 iCalendar reader for linking invitation mail to stored calendar events: extracts
 * only the top-level `VCALENDAR` `METHOD` and the first `VEVENT`'s `UID`, ignoring nested `VALARM` and non-event
 * components. Runs only on bytes already present locally.
 */

export interface IcsInvite {
  readonly uid: string;
  readonly method?: string;
}

/** Upper bound on local ICS files we parse (protects memory against malformed oversized files). */
export const MAX_ICS_BYTES = 2 * 1024 * 1024;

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

/** Splits one unfolded content line into its uppercased property name (before `;` or `:`) and trimmed value. */
function splitProperty(line: string): { name: string; value: string } | undefined {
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
  return { name, value: line.slice(colon + 1).trim() };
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

/**
 * Reads `UID` (from a direct `VEVENT` inside `VCALENDAR`) and `METHOD` (from `VCALENDAR`). Returns `undefined` when
 * the input is empty, oversized, malformed, or contains no `VEVENT` `UID`.
 */
export function parseIcsInvite(input: string | Uint8Array): IcsInvite | undefined {
  const raw = decodeInput(input);
  if (raw === undefined) return undefined;
  // RFC 5545 §3.1: unfold CRLF (or LF) followed by a single SPACE or HTAB.
  const lines = raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const stack: string[] = [];
  let method: string | undefined;
  let uid: string | undefined;

  for (const line of lines) {
    if (!line) continue;
    const prop = splitProperty(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      const comp = prop.value.toUpperCase();
      if (comp) stack.push(comp);
      continue;
    }
    if (prop.name === 'END') {
      const comp = prop.value.toUpperCase();
      const idx = stack.lastIndexOf(comp);
      if (idx !== -1) {
        stack.length = idx;
        if (idx === 0 && comp === 'VCALENDAR' && uid !== undefined) break;
      }
      continue;
    }
    if (stack.length === 1 && stack[0] === 'VCALENDAR') {
      if (prop.name === 'METHOD' && prop.value && method === undefined)
        method = prop.value.toUpperCase();
      continue;
    }
    if (stack.length === 2 && stack[0] === 'VCALENDAR' && stack[1] === 'VEVENT') {
      if (prop.name === 'UID' && prop.value && uid === undefined) uid = prop.value;
    }
  }

  if (!uid) return undefined;
  return method ? { uid, method } : { uid };
}
