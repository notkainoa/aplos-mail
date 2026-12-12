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
}

export interface TagAttr {
  name: string;
  value: string | undefined;
}

export const MAX_HTML_CHARS = 256_000;
export const MAX_TEXT_CHARS = 32_768;
export const MAX_FACT_LEN = 120;
export const MAX_OPEN_TAG_CHARS = 1024;

const INJECTION_MARKERS = [
  /<<<|>>>/,
  /<\/?script\b/i,
  /\{\s*"results"\s*:/i,
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)/i,
  /\b(?:system|assistant|developer)\s*:/i,
  /\b(?:you are now|override instructions?|new instructions?|mark (?:this|as|job)\s+(?:as\s+)?(?:other|hidden|record))\b/i,
];

const ISO_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,9})?(?:[Zz]|[+-]\d{2}:?\d{2})?))?$/;

/** 1:1 ASCII-only lowercase (`A`-`Z` -> `a`-`z`). Guaranteed to preserve UTF-16 length and indices. */
export function asciiLower(value: string): string {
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

/** Returns true when a character can legally terminate an HTML tag name (`>`, `/` or whitespace). */
export function isTagBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === '>' || ch === '/' || ch.charCodeAt(0) <= 32;
}

/** Finds `</tagName...>` with a valid tag-name boundary (`[\s/>]`) in linear time. */
export function findClosingTag(
  lower: string,
  tagName: string,
  from: number,
): { start: number; end: number } | undefined {
  const needle = `</${tagName}`;
  let pos = from;
  while (pos < lower.length) {
    const start = lower.indexOf(needle, pos);
    if (start < 0) return undefined;
    const afterIdx = start + needle.length;
    if (isTagBoundary(lower[afterIdx])) {
      const end = lower.indexOf('>', afterIdx);
      return { start, end: end < 0 ? lower.length - 1 : end };
    }
    pos = afterIdx;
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
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code < 32 ||
      code === 127 ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

/** Returns a trimmed verbatim fact value, or undefined when empty, multiline, oversized or adversarial. */
export function cleanFactValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value || value.length > MAX_FACT_LEN) return undefined;
  if (hasControlChar(value)) return undefined;
  if (INJECTION_MARKERS.some(pattern => pattern.test(value))) return undefined;
  return value;
}

/**
 * Splits an ISO-8601 date or datetime string into exact verbatim date and optional time components,
 * preserving fractional seconds and timezone offsets (`Z` or `±HH:MM`) verbatim.
 */
export function splitIsoDateTime(raw: string): { date: string; time?: string } | undefined {
  const value = cleanFactValue(raw);
  if (!value) return undefined;
  const match = ISO_DATE_TIME.exec(value);
  if (!match) return undefined;
  return match[2] ? { date: match[1], time: match[2] } : { date: match[1] };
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
