import {
  cleanFactValue,
  MAX_TEXT_CHARS,
  type ExtractedFact,
  type FactSource,
} from './structured-guard';

/**
 * Bounded, ReDoS-safe plain-text and header (`subject`, `from`) extractor for the four default
 * kinds: shipping, travel, bills and sign-in codes. Every value is returned verbatim as written.
 */

const MONTH_SRC =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const WEEKDAY_SRC = '(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]{0,6},?\\s+)?';
const DATE_SRC = `(?:\\d{4}-\\d{2}-\\d{2}|${WEEKDAY_SRC}${MONTH_SRC}\\s+\\d{1,2}(?:,?\\s+\\d{4})?|\\d{1,2}\\s+${MONTH_SRC}(?:\\s+\\d{4})?|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?)`;

const SHIPPING_CUE =
  /\b(?:shipp(?:ed|ing)|parcel|package|tracking|deliver(?:y|ed)|carrier|courier|out for delivery|in transit|arrives?)\b/i;
const TRACKING_LABELED =
  /\btracking(?:\s+(?:number|no\.?|#|id|code))?\s*(?:is|:|#)?\s*([A-Z0-9][A-Z0-9-]{5,34})\b/i;
const TRACKING_UPS = /\b(1Z[0-9A-Z]{16})\b/;
const CARRIER_LABELED =
  /\b(?:carrier|courier|shipped (?:via|by|with)|ships (?:via|by|with)|delivered by)\s*:?\s*([A-Z][A-Za-z0-9 &.-]{1,36}?)(?=[.,;!\n]|(?:\s+(?:on|by|with|and|tracking|expected|arrives)\b)|$)/i;
const CARRIER_KNOWN =
  /\b(UPS|FedEx|USPS|DHL Express|DHL|Royal Mail|Canada Post|Australia Post|OnTrac|LaserShip|Amazon Logistics|DPD|Evri|PostNL|Purolator)\b/;
const ARRIVAL_DATE = new RegExp(
  `\\b(?:arrives?(?:\\s+(?:on|by))?|arrival(?:\\s+date)?|expected(?:\\s+(?:delivery|arrival))?(?:\\s+date)?|estimated\\s+(?:delivery|arrival)(?:\\s+date)?|delivery\\s+date|delivered(?:\\s+(?:on|by))?)\\s*:?\\s*(${DATE_SRC})\\b`,
  'i',
);

const TRAVEL_CUE =
  /\b(?:flight|airline|boarding|departure|departing|departs|airport|itinerary|booking|reservation|check[- ]?in|hotel|train|gate|terminal|pnr|record locator)\b/i;
const FLIGHT_LABELED = /\bflight(?:\s+(?:number|no\.?|#))?\s*:?\s*([A-Z]{2}\s?\d{1,4})\b/i;
const BOOKING_LABELED =
  /\b(?:booking|confirmation|reservation|record locator|pnr)(?:\s+(?:number|no\.?|code|ref(?:erence)?|#))?\s*(?:is|:|#)?\s*([A-Z0-9][A-Z0-9-]{4,16})\b/i;
const TRAVEL_DATE = new RegExp(
  `\\b(?:departure\\s+date|flight\\s+date|travel\\s+date|check[- ]?in(?:\\s+date)?|departs(?:\\s+on)?|date)\\s*:?\\s*(${DATE_SRC})\\b`,
  'i',
);
const TRAVEL_TIME =
  /\b(?:departure\s+time|boarding\s+time|flight\s+time|check[- ]?in\s+time|departs(?:\s+at)?|time|at)\s*:?\s*(\d{1,2}:\d{2}(?:\s?[APap][Mm])?(?:\s?[A-Z]{2,4})?)\b/i;
const TRAVEL_PLACE =
  /\b(?:destination|arriving\s+(?:in|at)|departing\s+(?:from)?|airport|hotel|venue|location)\s*:?\s*([A-Z][A-Za-z0-9 ,()'&-]{1,48}?)(?=[.;!\n]|(?:\s+(?:on|at|for|with|flight|gate|terminal)\b)|$)/i;

const BILL_CUE =
  /\b(?:bill|invoice|statement|payment due|amount due|total due|balance due|pay by|minimum payment|autopay|payable to|utility|past due)\b/i;
const AMOUNT_LABELED =
  /\b(?:amount due|total due|balance due|total amount|payment amount|invoice total|minimum payment|amount|total)\s*(?:is|:)?\s*([$€£¥]\s?\d[\d,]*(?:\.\d{2})?|(?:USD|EUR|GBP|CAD|AUD)\s?\d[\d,]*(?:\.\d{2})?)\b/i;
const AMOUNT_CURRENCY = /([$€£¥]\d[\d,]*(?:\.\d{2})?)\b/;
const BILL_DUE_DATE = new RegExp(
  `\\b(?:due\\s+date|payment\\s+due(?:\\s+(?:on|by))?|pay\\s+by|due(?:\\s+(?:on|by))?)\\s*:?\\s*(${DATE_SRC})\\b`,
  'i',
);
const PAYEE_LABELED =
  /\b(?:who to pay|payable to|pay to|payee|billed by|biller)\s*:?\s*([A-Z][A-Za-z0-9 &.,'-]{1,48}?)(?=[.;!\n]|(?:\s+(?:by|on|for|before|due)\b)|$)/i;
const GENERIC_SENDER =
  /^(?:no[- ]?reply|do[- ]?not[- ]?reply|billing|invoices?|payments?|notifications?|alerts?|support|accounts?|info|hello|team|admin)$/i;

const AUTH_CUE =
  /\b(?:sign[- ]?in|log[- ]?in|login|verification|verify|one[- ]?time|otp|passcode|2fa|two[- ]?(?:factor|step)|security code|authentication|access code)\b/i;
const CODE_LABELED =
  /\b(?:verification|security|sign[- ]?in|log[- ]?in|one[- ]?time|confirmation|access|authentication|2fa|otp)\s+(?:code|passcode|pin|password)\s*(?:is|:|-)?\s*([0-9]{4,8}|[0-9]{3}-[0-9]{3}|[0-9]{3}\s[0-9]{3})\b/i;
const CODE_REVERSE =
  /\b([0-9]{4,8}|[0-9]{3}-[0-9]{3})\s+is\s+your\s+(?:[A-Za-z0-9-]+\s+){0,3}(?:verification|security|sign[- ]?in|log[- ]?in|one[- ]?time|confirmation|access|authentication|2fa|otp)?\s*(?:code|passcode|pin)\b/i;
const CODE_SHORT = /\b(?:code|passcode|pin)\s*(?:is|:)\s*([0-9]{4,8}|[0-9]{3}-[0-9]{3})\b/i;
const CODE_STANDALONE = /^([0-9]{4,8}|[0-9]{3}-[0-9]{3})$/;

function push(
  out: ExtractedFact[],
  kind: ExtractedFact['kind'],
  name: string,
  raw: string | undefined,
  source: FactSource,
): void {
  const value = cleanFactValue(raw);
  if (value) out.push({ kind, name, value, source });
}

function isYear(token: string): boolean {
  if (!/^\d{4}$/.test(token)) return false;
  const year = Number(token);
  return year >= 1990 && year <= 2099;
}

const NON_ENTITY_START =
  /^(?:the|your|our|my|this|that|their|his|her|its|a|an|tracking|order|package|parcel)\b/i;

function isProperEntity(value: string | undefined): value is string {
  return Boolean(value && /^[A-Z]/.test(value) && !NON_ENTITY_START.test(value));
}

function extractShippingFrom(
  text: string,
  source: FactSource,
  out: ExtractedFact[],
  inContext: boolean,
): void {
  if (!inContext && !SHIPPING_CUE.test(text)) return;

  const labeledTrack = TRACKING_LABELED.exec(text)?.[1];
  if (labeledTrack && /\d/.test(labeledTrack)) {
    push(out, 'shipping', 'tracking number', labeledTrack, source);
  } else {
    const ups = TRACKING_UPS.exec(text)?.[1];
    if (ups) push(out, 'shipping', 'tracking number', ups, source);
  }

  const labeledCarrier = CARRIER_LABELED.exec(text)?.[1];
  const carrier =
    (isProperEntity(labeledCarrier) ? labeledCarrier : undefined) ?? CARRIER_KNOWN.exec(text)?.[1];
  if (carrier) push(out, 'shipping', 'carrier', carrier, source);

  const arrival = ARRIVAL_DATE.exec(text)?.[1];
  if (arrival) push(out, 'shipping', 'arrival date', arrival, source);
}

function extractTravelFrom(
  text: string,
  source: FactSource,
  out: ExtractedFact[],
  inContext: boolean,
): void {
  if (!inContext && !TRAVEL_CUE.test(text)) return;

  const flight = FLIGHT_LABELED.exec(text)?.[1];
  if (flight && /^[A-Z]{2}\s?\d{1,4}$/.test(flight)) {
    push(out, 'travel', 'flight or booking number', flight, source);
  } else {
    const booking = BOOKING_LABELED.exec(text)?.[1];
    if (booking && (/\d/.test(booking) || /^[A-Z0-9]{6}$/.test(booking))) {
      push(out, 'travel', 'flight or booking number', booking, source);
    }
  }

  const date = TRAVEL_DATE.exec(text)?.[1];
  if (date) push(out, 'travel', 'date', date, source);

  const time = TRAVEL_TIME.exec(text)?.[1];
  if (time) push(out, 'travel', 'time', time, source);

  const place = TRAVEL_PLACE.exec(text)?.[1];
  if (isProperEntity(place)) push(out, 'travel', 'place', place, source);
}

function extractBillFrom(
  text: string,
  source: FactSource,
  out: ExtractedFact[],
  inContext: boolean,
): void {
  if (!inContext && !BILL_CUE.test(text)) return;

  const amount = AMOUNT_LABELED.exec(text)?.[1] ?? AMOUNT_CURRENCY.exec(text)?.[1];
  if (amount) push(out, 'bills', 'amount', amount, source);

  const due = BILL_DUE_DATE.exec(text)?.[1];
  if (due) push(out, 'bills', 'due date', due, source);

  const payee = PAYEE_LABELED.exec(text)?.[1];
  if (isProperEntity(payee)) push(out, 'bills', 'who to pay', payee, source);
}

function standaloneCode(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = CODE_STANDALONE.exec(trimmed);
    if (match && !isYear(match[1])) return match[1];
  }
  return undefined;
}

function extractSignInCodeFrom(
  text: string,
  source: FactSource,
  out: ExtractedFact[],
  inContext: boolean,
): void {
  if (!inContext && !AUTH_CUE.test(text)) return;

  const code =
    CODE_LABELED.exec(text)?.[1] ??
    CODE_REVERSE.exec(text)?.[1] ??
    CODE_SHORT.exec(text)?.[1] ??
    (source === 'text' ? standaloneCode(text) : undefined);
  if (code) push(out, 'sign-in codes', 'code', code, source);
}

function cleanPayeeFromName(fromName: string | undefined): string | undefined {
  const cleaned = cleanFactValue(fromName);
  if (!cleaned) return undefined;
  if (cleaned.includes('@') || GENERIC_SENDER.test(cleaned)) return undefined;
  return cleaned;
}

/** Extracts deterministic structured facts from email headers and plain text. */
export function extractTextAndHeaderFacts(input: {
  subject?: string;
  fromName?: string;
  text?: string;
}): ExtractedFact[] {
  const subject = (input.subject ?? '').slice(0, 512);
  const text = (input.text ?? '').slice(0, MAX_TEXT_CHARS);
  const combined = `${subject}\n${text}`;

  const shippingCtx = SHIPPING_CUE.test(combined);
  const travelCtx = TRAVEL_CUE.test(combined);
  const billCtx = BILL_CUE.test(combined);
  const authCtx = AUTH_CUE.test(combined);

  const out: ExtractedFact[] = [];
  if (subject) {
    extractShippingFrom(subject, 'header', out, shippingCtx);
    extractTravelFrom(subject, 'header', out, travelCtx);
    extractBillFrom(subject, 'header', out, billCtx);
    extractSignInCodeFrom(subject, 'header', out, authCtx);
  }
  if (text) {
    extractShippingFrom(text, 'text', out, shippingCtx);
    extractTravelFrom(text, 'text', out, travelCtx);
    extractBillFrom(text, 'text', out, billCtx);
    extractSignInCodeFrom(text, 'text', out, authCtx);
  }
  if (billCtx && !out.some(f => f.name === 'who to pay')) {
    const payee = cleanPayeeFromName(input.fromName);
    if (payee) push(out, 'bills', 'who to pay', payee, 'header');
  }
  return out;
}
