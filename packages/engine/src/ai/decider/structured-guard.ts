/**
 * Shared types, bounds and safety guards for deterministic structured-fact pre-extraction.
 * Values are never synthesized or reformatted: only clean, single-line, verbatim strings survive.
 */

export type ExtractedKind = 'shipping' | 'travel' | 'bills' | 'sign-in codes';
export type FactSource = 'json-ld' | 'html' | 'header' | 'text';

export interface ExtractedFact {
  name: string;
  value: string;
  kind: ExtractedKind;
  source: FactSource;
}

export interface ExtractedLink {
  label: string;
  url: string;
}

export interface StructuredExtractInput {
  subject?: string;
  fromName?: string;
  fromAddress?: string;
  text?: string;
  html?: string;
}

export interface StructuredExtractResult {
  facts: readonly ExtractedFact[];
  /** Visible HTML markup facts eligible for kind-scoped backstopping (never JSON-LD or `<meta>`). */
  backstop: readonly ExtractedFact[];
  /** Visible text stripped from unseen HTML (never JSON-LD, `<meta>`, comments or hidden elements). */
  extraSource: string;
  /** Verified visible `https://` links from unseen HTML or text, for safe per-email CTA actions. */
  links?: readonly ExtractedLink[];
}

export interface TagAttr {
  name: string;
  value: string | undefined;
}

export const MAX_HTML_CHARS = 256_000;
export const MAX_TEXT_CHARS = 32_768;
export const MAX_FACT_LEN = 120;
export const MAX_OPEN_TAG_CHARS = 1024;
export const MAX_LINKS = 10;
export const MAX_LINK_LABEL_LEN = 80;

const INJECTION_MARKERS = [
  /<<<|>>>/,
  /<\/?script\b/i,
  /\{\s*"results"\s*:/i,
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)/i,
  /\b(?:system|assistant|developer)\s*:/i,
  /\b(?:you are now|override instructions?|new instructions?|mark (?:this|as|job)\s+(?:as\s+)?(?:other|hidden|record))\b/i,
];

/** True when untrusted text looks like a prompt-injection attempt. */
export function hasInjectionMarker(value: string): boolean {
  return INJECTION_MARKERS.some(pattern => pattern.test(value));
}

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ]((\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(?:([Zz])|([+-])(\d{2}):?(\d{2}))?))?$/;

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const DISALLOWED_CONTROL_CHAR = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** 1:1 ASCII-only lowercase (`A`-`Z` -> `a`-`z`). Guaranteed to preserve UTF-16 length and indices. */
export function asciiLower(value: string): string {
  if (!/[A-Z]/.test(value)) return value;
  let out = '';
  let last = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      if (i > last) out += value.slice(last, i);
      out += String.fromCharCode(code + 32);
      last = i + 1;
    }
  }
  if (last === 0) return value;
  if (last < value.length) out += value.slice(last);
  return out;
}

/** Finds the closing `>` of a tag starting after `<`, ignoring `>` inside quoted attribute values. */
export function findTagEnd(html: string, from: number, maxScan?: number): number {
  const limit = maxScan === undefined ? html.length : Math.min(html.length, from + maxScan);
  let quote = 0;
  for (let i = from; i < limit; i += 1) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
    } else if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    }
  }
  return -1;
}

/** Returns true when a UTF-16 code unit can legally terminate an HTML tag name (`>`, `/` or whitespace). */
export function isTagBoundaryCode(code: number): boolean {
  return code <= 32 || code === 62 || code === 47;
}

/** Returns true when a character can legally terminate an HTML tag name (`>`, `/` or whitespace). */
export function isTagBoundary(ch: string | undefined): boolean {
  return ch === undefined || isTagBoundaryCode(ch.charCodeAt(0));
}

/** Reads only the closing flag, tag name, and name-end offset from an already ASCII-lowercased HTML tag slice. */
export function readTagHeadName(
  lower: string,
  start: number,
  end: number,
): { tagName: string; closing: boolean; nameEnd: number } {
  let i = start;
  while (i < end && lower.charCodeAt(i) <= 32) i += 1;
  const closing = i < end && lower.charCodeAt(i) === 47;
  if (closing) {
    i += 1;
    while (i < end && lower.charCodeAt(i) <= 32) i += 1;
  }
  const nameStart = i;
  while (i < end && !isTagBoundaryCode(lower.charCodeAt(i))) i += 1;
  return { tagName: lower.slice(nameStart, i), closing, nameEnd: i };
}

/** Parses an HTML tag's inner slice (between `<` and `>`) into its lowercased name, closing flag and attribute text. */
export function parseTagHead(tagSlice: string): {
  tagName: string;
  attrText: string;
  closing: boolean;
} {
  const trimmed = tagSlice.trimStart();
  const closing = trimmed.startsWith('/');
  const body = closing ? trimmed.slice(1).trimStart() : trimmed;
  let nameEnd = 0;
  while (nameEnd < body.length && !isTagBoundary(body[nameEnd])) nameEnd += 1;
  return {
    tagName: asciiLower(body.slice(0, nameEnd)),
    attrText: body.slice(nameEnd),
    closing,
  };
}

/** Returns true when `lower[nameStart..nameEnd]` equals the ASCII-lowercase `expected` tag name without slicing. */
export function matchesLowerTag(
  lower: string,
  nameStart: number,
  nameEnd: number,
  expected: string,
): boolean {
  return nameEnd - nameStart === expected.length && lower.startsWith(expected, nameStart);
}

/** Finds the end `>` index of the matching closing tag (e.g. `'</script'`) without allocating, or -1 if absent. */
export function findClosingTagEnd(lower: string, closeNeedle: string, from: number): number {
  let pos = from;
  const nlen = closeNeedle.length;
  while (pos < lower.length) {
    const start = lower.indexOf(closeNeedle, pos);
    if (start < 0) return -1;
    const afterIdx = start + nlen;
    if (afterIdx >= lower.length || isTagBoundaryCode(lower.charCodeAt(afterIdx))) {
      const end = lower.indexOf('>', afterIdx);
      return end < 0 ? lower.length - 1 : end;
    }
    pos = afterIdx;
  }
  return -1;
}

/** Finds `</tagName...>` with a valid tag-name boundary (`[\s/>]`), optionally bounded to `maxStart`. */
export function findClosingTag(
  lower: string,
  tagName: string,
  from: number,
  maxStart?: number,
): { start: number; end: number } | undefined {
  const needle = `</${tagName}`;
  const hasLimit = maxStart !== undefined;
  const windowEnd = hasLimit ? Math.min(lower.length, maxStart + needle.length + 1) : lower.length;
  const haystack = hasLimit ? lower.slice(from, windowEnd) : lower;
  const offset = hasLimit ? from : 0;
  let pos = hasLimit ? 0 : from;
  while (pos < haystack.length) {
    const rel = haystack.indexOf(needle, pos);
    if (rel < 0) return undefined;
    const start = offset + rel;
    if (hasLimit && start > maxStart) return undefined;
    const afterIdx = start + needle.length;
    if (afterIdx >= lower.length || isTagBoundaryCode(lower.charCodeAt(afterIdx))) {
      if (hasLimit) {
        const gtWindow = lower.slice(
          afterIdx,
          Math.min(lower.length, afterIdx + MAX_OPEN_TAG_CHARS),
        );
        const relGt = gtWindow.indexOf('>');
        if (relGt < 0) return undefined;
        return { start, end: afterIdx + relGt };
      }
      const end = lower.indexOf('>', afterIdx);
      return { start, end: end < 0 ? lower.length - 1 : end };
    }
    pos = rel + needle.length;
  }
  return undefined;
}

function skipWs(text: string, start: number): number {
  let i = start;
  while (i < text.length && text.charCodeAt(i) <= 32) i += 1;
  return i;
}

function readAttrValue(attrs: string, start: number): { value: string; next: number } {
  const len = attrs.length;
  let i = skipWs(attrs, start);
  if (i >= len) return { value: '', next: len };
  const q = attrs.charCodeAt(i);
  if (q === 34 || q === 39) {
    i += 1;
    const valStart = i;
    while (i < len && attrs.charCodeAt(i) !== q) i += 1;
    return { value: attrs.slice(valStart, i), next: i < len ? i + 1 : len };
  }
  const valStart = i;
  while (i < len && attrs.charCodeAt(i) > 32 && attrs.charCodeAt(i) !== 62) i += 1;
  return { value: attrs.slice(valStart, i), next: i };
}

/** Linear O(n), quote-aware HTML attribute parser for a single tag's attribute substring. */
export function scanTagAttrs(attrs: string): TagAttr[] {
  const out: TagAttr[] = [];
  let i = 0;
  const len = attrs.length;
  while (i < len) {
    while (i < len && (attrs.charCodeAt(i) <= 32 || attrs.charCodeAt(i) === 47)) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len) {
      const ch = attrs.charCodeAt(i);
      if (ch <= 32 || ch === 61 || ch === 47 || ch === 62) break;
      i += 1;
    }
    const name = asciiLower(attrs.slice(nameStart, i));
    if (!name) {
      i += 1;
      continue;
    }
    i = skipWs(attrs, i);
    if (i >= len || attrs.charCodeAt(i) !== 61) {
      out.push({ name, value: undefined });
      continue;
    }
    const parsed = readAttrValue(attrs, i + 1);
    out.push({ name, value: parsed.value });
    i = parsed.next;
  }
  return out;
}

function hasControlChar(value: string): boolean {
  return DISALLOWED_CONTROL_CHAR.test(value);
}

/** Returns a trimmed verbatim fact value, or undefined when empty, multiline, oversized or adversarial. */
export function cleanFactValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value || value.length > MAX_FACT_LEN) return undefined;
  if (hasControlChar(raw)) return undefined;
  if (INJECTION_MARKERS.some(pattern => pattern.test(value))) return undefined;
  return value;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = month === 2 && isLeap ? 29 : MONTH_DAYS[month - 1];
  return day <= maxDay;
}

function isValidTimeAndOffset(
  hourStr: string,
  minStr: string,
  secStr: string | undefined,
  tzHourStr: string | undefined,
  tzMinStr: string | undefined,
): boolean {
  const hour = Number(hourStr);
  const minute = Number(minStr);
  if (hour > 23 || minute > 59) return false;
  if (secStr !== undefined && Number(secStr) > 59) return false;
  if (tzHourStr !== undefined && tzMinStr !== undefined) {
    const tzHour = Number(tzHourStr);
    const tzMin = Number(tzMinStr);
    if (tzMin > 59) return false;
    if (tzHour > 14 || (tzHour === 14 && tzMin > 0)) return false;
  }
  return true;
}

/**
 * Splits an ISO-8601 date or datetime string into exact verbatim date and optional time components,
 * validating calendar, clock and timezone offset ranges while preserving fractional seconds and
 * timezone offsets (`Z` or `±HH:MM`) verbatim.
 */
export function splitIsoDateTime(raw: string): { date: string; time?: string } | undefined {
  const value = cleanFactValue(raw);
  if (!value) return undefined;
  const match = ISO_DATE_TIME.exec(value);
  if (!match) return undefined;
  if (!isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) return undefined;
  if (match[4] && !isValidTimeAndOffset(match[5], match[6], match[7], match[10], match[11])) {
    return undefined;
  }
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return match[4] ? { date, time: match[4] } : { date };
}

/** Maps a normalized HTML/text label to a treatment fact name and kind. */
export function matchFactLabel(label: string): { kind: ExtractedKind; name: string } | undefined {
  const normalized = asciiLower(label)
    .replace(/[^a-z0-9#]+/g, ' ')
    .trim();
  if (!normalized) return undefined;
  if (
    /^(?:tracking|tracking number|tracking no|tracking #|tracking id|tracking code)$/.test(
      normalized,
    )
  ) {
    return { kind: 'shipping', name: 'tracking number' };
  }
  if (
    /^(?:carrier|shipping carrier|courier|shipped via|shipped by|delivery service)$/.test(
      normalized,
    )
  ) {
    return { kind: 'shipping', name: 'carrier' };
  }
  if (
    /^(?:arrival date|estimated delivery|expected delivery|expected arrival|delivery date|arrives|estimated arrival)$/.test(
      normalized,
    )
  ) {
    return { kind: 'shipping', name: 'arrival date' };
  }
  if (
    /^(?:flight|flight number|flight no|flight #|booking number|booking reference|booking ref|booking code|confirmation number|confirmation code|reservation number|reservation code|record locator|pnr)$/.test(
      normalized,
    )
  ) {
    return { kind: 'travel', name: 'flight or booking number' };
  }
  if (/^(?:departure date|flight date|travel date|check in date|checkin date)$/.test(normalized)) {
    return { kind: 'travel', name: 'date' };
  }
  if (
    /^(?:departure time|flight time|boarding time|check in time|checkin time)$/.test(normalized)
  ) {
    return { kind: 'travel', name: 'time' };
  }
  if (
    /^(?:destination|arrival airport|departure airport|airport|hotel|venue|location)$/.test(
      normalized,
    )
  ) {
    return { kind: 'travel', name: 'place' };
  }
  if (
    /^(?:amount|amount due|total due|balance due|total amount|payment due|payment amount|invoice total|minimum payment)$/.test(
      normalized,
    )
  ) {
    return { kind: 'bills', name: 'amount' };
  }
  if (/^(?:due date|payment due date|pay by)$/.test(normalized)) {
    return { kind: 'bills', name: 'due date' };
  }
  if (
    /^(?:who to pay|payee|payable to|pay to|billed by|merchant|vendor|biller)$/.test(normalized)
  ) {
    return { kind: 'bills', name: 'who to pay' };
  }
  if (
    /^(?:verification code|security code|sign in code|signin code|login code|one time code|one time passcode|passcode|otp|access code|authentication code|2fa code)$/.test(
      normalized,
    )
  ) {
    return { kind: 'sign-in codes', name: 'code' };
  }
  return undefined;
}
