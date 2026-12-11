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
  /** Clean visible text and verbatim JSON-LD values from HTML, used for exact-fact checks. */
  extraSource: string;
}

export const MAX_HTML_CHARS = 256_000;
export const MAX_TEXT_CHARS = 32_768;
export const MAX_FACT_LEN = 120;

const INJECTION_MARKERS = [
  /<<<|>>>/,
  /<\/?script\b/i,
  /\{\s*"results"\s*:/i,
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)/i,
  /\b(?:system|assistant|developer)\s*:/i,
  /\b(?:you are now|override instructions?|new instructions?|mark (?:this|as|job)\s+(?:as\s+)?(?:other|hidden|record))\b/i,
];

const ISO_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?(?:[Zz]|[+-]\d{2}:?\d{2})?$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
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

/** Splits an ISO-8601 date or datetime string into exact verbatim date and optional time components. */
export function splitIsoDateTime(raw: string): { date: string; time?: string } | undefined {
  const value = cleanFactValue(raw);
  if (!value) return undefined;
  const match = ISO_DATE_TIME.exec(value);
  if (!match) return undefined;
  return match[2] ? { date: match[1], time: match[2] } : { date: match[1] };
}

/** Maps a normalized HTML/text label to a treatment fact name and kind. */
export function matchFactLabel(label: string): { kind: ExtractedKind; name: string } | undefined {
  const normalized = label
    .toLowerCase()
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
