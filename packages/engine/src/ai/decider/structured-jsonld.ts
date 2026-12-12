import {
  asciiLower,
  cleanFactValue,
  findClosingTag,
  findClosingTagEnd,
  matchesLowerTag,
  MAX_HTML_CHARS,
  MAX_OPEN_TAG_CHARS,
  scanTagAttrs,
  splitIsoDateTime,
  type ExtractedFact,
  type ExtractedKind,
} from './structured-guard';

/**
 * Bounded, linear-time JSON-LD (`<script type="application/ld+json">`) extractor for
 * ParcelDelivery, Travel Reservations (Flight/Train/Bus/Lodging/Event) and Invoice schemas.
 * Never throws on malformed or adversarial HTML/JSON.
 * Keeps entity fields cohesive per kind instead of mixing fields across multiple nodes.
 */

const MAX_SCRIPT_BLOCKS = 16;
const MAX_JSONLD_CHARS = 65_536;
const MAX_NODES = 128;
const MAX_DEPTH = 10;

type JsonObject = Record<string, unknown>;

interface EntityGroup {
  kind: ExtractedKind;
  facts: ExtractedFact[];
}

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Checks whether a `<script ...>` open-tag attribute string declares `application/ld+json`. */
function isJsonLdTag(attrs: string): boolean {
  for (const attr of scanTagAttrs(attrs)) {
    if (attr.name !== 'type' || attr.value === undefined) continue;
    const mime = asciiLower(attr.value).split(';')[0].trim();
    if (mime === 'application/ld+json') return true;
  }
  return false;
}

function fastTagEnd(html: string, from: number, maxScan: number): number {
  const gt = html.indexOf('>', from);
  return gt >= 0 && gt - from < maxScan ? gt : -1;
}

function scanTagEnd(html: string, from: number, maxScan: number): number {
  const limit = Math.min(html.length, from + maxScan);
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

function skipTagName(lower: string, start: number, end: number): number {
  let i = start;
  while (i < end) {
    const c = lower.charCodeAt(i);
    if (c <= 32 || c === 62 || c === 47) break;
    i += 1;
  }
  return i;
}

function consumeScriptOrStyle(
  bounded: string,
  lower: string,
  nameStart: number,
  nameEnd: number,
  rawGt: number,
  gt: number,
  blocks: string[],
): number {
  if (matchesLowerTag(lower, nameStart, nameEnd, 'style')) {
    const closeEnd = findClosingTagEnd(lower, '</style', gt + 1);
    return closeEnd < 0 ? bounded.length : closeEnd + 1;
  }
  if (!matchesLowerTag(lower, nameStart, nameEnd, 'script')) return gt + 1;
  if (rawGt < 0 || nameEnd >= gt) {
    const closeEnd = findClosingTagEnd(lower, '</script', gt + 1);
    return closeEnd < 0 ? bounded.length : closeEnd + 1;
  }
  const close = findClosingTag(lower, 'script', gt + 1);
  if (!close) return bounded.length;
  if (isJsonLdTag(bounded.slice(nameEnd, gt))) {
    const content = bounded.slice(gt + 1, close.start).trim();
    if (content && content.length <= MAX_JSONLD_CHARS) blocks.push(content);
  }
  return close.end + 1;
}

/** Single-pass, quote-aware O(n) HTML tag tokenizer for `<script type="application/ld+json">` blocks. */
function findJsonLdBlocks(html: string): string[] {
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const lower = asciiLower(bounded);
  if (!lower.includes('<script') || !lower.includes('ld+json')) return [];
  const hasQuotes = bounded.includes('"') || bounded.includes("'");
  const openTagScan = MAX_OPEN_TAG_CHARS * 2;
  const blocks: string[] = [];
  let pos = 0;

  while (pos < bounded.length && blocks.length < MAX_SCRIPT_BLOCKS) {
    const lt = bounded.indexOf('<', pos);
    if (lt < 0) break;

    if (bounded.startsWith('<!--', lt)) {
      const commentEnd = bounded.indexOf('-->', lt + 4);
      pos = commentEnd < 0 ? bounded.length : commentEnd + 3;
      continue;
    }

    const rawGt = hasQuotes
      ? scanTagEnd(bounded, lt + 1, openTagScan)
      : fastTagEnd(bounded, lt + 1, openTagScan);
    const gt = rawGt < 0 ? bounded.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) break;

    let i = lt + 1;
    while (i < gt && lower.charCodeAt(i) <= 32) i += 1;
    if (i < gt && lower.charCodeAt(i) === 115) {
      const nameEnd = skipTagName(lower, i, gt);
      pos = consumeScriptOrStyle(bounded, lower, i, nameEnd, rawGt, gt, blocks);
      continue;
    }

    pos = gt + 1;
  }
  return blocks;
}

/** Normalizes `@type` values (string, array, or schema.org URL) to bare type names. */
function schemaTypes(node: JsonObject): string[] {
  const raw = node['@type'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return list
    .filter((t): t is string => typeof t === 'string')
    .map(t => t.trim().replace(/^https?:\/\/schema\.org\//i, ''));
}

function stringOrName(value: unknown): string | undefined {
  if (typeof value === 'string') return cleanFactValue(value);
  if (isObject(value)) return cleanFactValue(value.name);
  return undefined;
}

function scalarString(value: unknown): string | undefined {
  if (typeof value === 'string') return cleanFactValue(value);
  if (typeof value === 'number' && Number.isFinite(value)) return cleanFactValue(String(value));
  return undefined;
}

function pushFact(facts: ExtractedFact[], kind: ExtractedKind, name: string, raw: unknown): void {
  const value = cleanFactValue(raw);
  if (!value) return;
  facts.push({ kind, name, value, source: 'json-ld' });
}

function pushDateAndMaybeTime(
  facts: ExtractedFact[],
  kind: ExtractedKind,
  dateName: string,
  raw: unknown,
  timeName?: string,
): void {
  const value = cleanFactValue(raw);
  if (!value) return;
  const iso = splitIsoDateTime(value);
  if (iso) {
    facts.push({ kind, name: dateName, value: iso.date, source: 'json-ld' });
    if (timeName && iso.time) {
      facts.push({ kind, name: timeName, value: iso.time, source: 'json-ld' });
    }
    return;
  }
  facts.push({ kind, name: dateName, value, source: 'json-ld' });
}

function extractParcelDelivery(node: JsonObject, entities: EntityGroup[]): void {
  const facts: ExtractedFact[] = [];
  const carrier = stringOrName(node.carrier) ?? stringOrName(node.provider);
  if (carrier) pushFact(facts, 'shipping', 'carrier', carrier);
  const tracking = scalarString(node.trackingNumber);
  if (tracking) pushFact(facts, 'shipping', 'tracking number', tracking);
  const arrival = node.expectedArrivalUntil ?? node.expectedArrivalFrom ?? node.expectedArrival;
  if (typeof arrival === 'string') {
    pushDateAndMaybeTime(facts, 'shipping', 'arrival date', arrival);
  }
  if (facts.length) entities.push({ kind: 'shipping', facts });
}

function airportLabel(airport: unknown): string | undefined {
  if (typeof airport === 'string') return cleanFactValue(airport);
  if (!isObject(airport)) return undefined;
  return cleanFactValue(airport.name) ?? cleanFactValue(airport.iataCode);
}

function reservationPlace(node: JsonObject, target: JsonObject | undefined): string | undefined {
  if (target) {
    const arrival = airportLabel(target.arrivalAirport);
    if (arrival) return arrival;
    const departure = airportLabel(target.departureAirport);
    if (departure) return departure;
    const station =
      stringOrName(target.arrivalStation) ??
      stringOrName(target.departureStation) ??
      stringOrName(target.arrivalBusStop) ??
      stringOrName(target.departureBusStop);
    if (station) return station;
    const location = stringOrName(target.location);
    if (location) return location;
    if (isObject(target.address)) {
      const city = cleanFactValue(target.address.addressLocality);
      if (city) return city;
    }
    const targetName = cleanFactValue(target.name);
    if (targetName) return targetName;
  }
  return stringOrName(node.location);
}

function extractReservation(node: JsonObject, entities: EntityGroup[]): void {
  const facts: ExtractedFact[] = [];
  const target = isObject(node.reservationFor) ? node.reservationFor : undefined;
  const code =
    scalarString(target?.flightNumber) ??
    scalarString(target?.trainNumber) ??
    scalarString(target?.busNumber) ??
    scalarString(node.flightNumber) ??
    scalarString(node.reservationNumber) ??
    scalarString(node.reservationId) ??
    scalarString(node.confirmationNumber);
  if (code) pushFact(facts, 'travel', 'flight or booking number', code);

  const when =
    target?.departureTime ??
    target?.startDate ??
    node.checkinDate ??
    node.checkinTime ??
    node.startDate;
  if (typeof when === 'string') {
    pushDateAndMaybeTime(facts, 'travel', 'date', when, 'time');
  }

  const place = reservationPlace(node, target);
  if (place) pushFact(facts, 'travel', 'place', place);
  if (facts.length) entities.push({ kind: 'travel', facts });
}

function amountFromPriceSpec(raw: unknown): string | undefined {
  if (typeof raw === 'string') return cleanFactValue(raw);
  if (typeof raw === 'number' && Number.isFinite(raw)) return cleanFactValue(String(raw));
  if (!isObject(raw)) return undefined;
  return scalarString(raw.price) ?? scalarString(raw.value) ?? scalarString(raw.amount);
}

function extractInvoice(node: JsonObject, entities: EntityGroup[]): void {
  const facts: ExtractedFact[] = [];
  const amount =
    amountFromPriceSpec(node.totalPaymentDue) ?? amountFromPriceSpec(node.minimumPaymentDue);
  if (amount) pushFact(facts, 'bills', 'amount', amount);

  const due = node.paymentDueDate ?? node.paymentDue;
  if (typeof due === 'string') {
    pushDateAndMaybeTime(facts, 'bills', 'due date', due);
  }

  const payee =
    stringOrName(node.provider) ??
    stringOrName(node.broker) ??
    stringOrName(node.seller) ??
    stringOrName(node.merchant) ??
    stringOrName(node.organization);
  if (payee) pushFact(facts, 'bills', 'who to pay', payee);
  if (facts.length) entities.push({ kind: 'bills', facts });
}

const RESERVATION_TYPES = new Set([
  'FlightReservation',
  'TrainReservation',
  'BusReservation',
  'LodgingReservation',
  'EventReservation',
  'RentalCarReservation',
  'Reservation',
]);

function visitNode(
  value: unknown,
  entities: EntityGroup[],
  state: { visited: number },
  depth: number,
): void {
  if (depth > MAX_DEPTH || state.visited >= MAX_NODES || value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (state.visited >= MAX_NODES) break;
      visitNode(entry, entities, state, depth + 1);
    }
    return;
  }
  if (!isObject(value)) return;
  state.visited += 1;

  const types = schemaTypes(value);
  if (types.includes('ParcelDelivery')) extractParcelDelivery(value, entities);
  if (types.some(t => RESERVATION_TYPES.has(t))) extractReservation(value, entities);
  if (types.includes('Invoice')) extractInvoice(value, entities);

  if (Array.isArray(value['@graph'])) {
    visitNode(value['@graph'], entities, state, depth + 1);
  }
  if (value.itemShipped || value.deliveryStatus || value.partOfOrder) {
    if (isObject(value.partOfOrder)) visitNode(value.partOfOrder, entities, state, depth + 1);
  }
}

/** Keeps the single most complete entity per kind so fields from two legs or parcels are never mixed. */
function selectCohesiveFacts(entities: readonly EntityGroup[]): ExtractedFact[] {
  const bestByKind = new Map<ExtractedKind, EntityGroup>();
  for (const entity of entities) {
    const current = bestByKind.get(entity.kind);
    if (!current || entity.facts.length > current.facts.length) {
      bestByKind.set(entity.kind, entity);
    }
  }
  const out: ExtractedFact[] = [];
  for (const group of bestByKind.values()) {
    out.push(...group.facts);
  }
  return out;
}

/** Extracts deterministic structured facts from `<script type="application/ld+json">` blocks in HTML. */
export function extractJsonLdFacts(html: string): { facts: ExtractedFact[] } {
  if (!html) return { facts: [] };
  const blocks = findJsonLdBlocks(html);
  const entities: EntityGroup[] = [];
  const state = { visited: 0 };
  for (const raw of blocks) {
    if (state.visited >= MAX_NODES) break;
    try {
      const parsed: unknown = JSON.parse(raw);
      visitNode(parsed, entities, state, 0);
    } catch {
      // Malformed JSON-LD is skipped silently.
    }
  }
  return { facts: selectCohesiveFacts(entities) };
}
