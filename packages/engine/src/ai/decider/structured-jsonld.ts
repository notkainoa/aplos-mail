import {
  cleanFactValue,
  MAX_HTML_CHARS,
  splitIsoDateTime,
  type ExtractedFact,
} from './structured-guard';

/**
 * Bounded, linear-time JSON-LD (`<script type="application/ld+json">`) extractor for
 * ParcelDelivery, Travel Reservations (Flight/Train/Bus/Lodging/Event) and Invoice schemas.
 * Never throws on malformed or adversarial HTML/JSON.
 */

const MAX_SCRIPT_BLOCKS = 16;
const MAX_JSONLD_CHARS = 65_536;
const MAX_NODES = 128;
const MAX_DEPTH = 10;

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Checks whether a `<script ...>` open-tag attribute string declares `application/ld+json`. */
function isJsonLdTag(attrs: string): boolean {
  const lower = attrs.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf('type', pos);
    if (idx < 0) return false;
    const before = idx === 0 ? ' ' : lower[idx - 1];
    const after = lower[idx + 4] ?? '';
    pos = idx + 4;
    if (!/\s/.test(before) || (after !== '=' && !/\s/.test(after))) continue;
    const eqIdx = lower.indexOf('=', idx + 4);
    if (eqIdx < 0) return false;
    if (lower.slice(idx + 4, eqIdx).trim() !== '') continue;
    const afterEq = lower.slice(eqIdx + 1).trimStart();
    if (!afterEq) return false;
    const quote = afterEq[0] === '"' || afterEq[0] === "'" ? afterEq[0] : '';
    const end = quote ? afterEq.indexOf(quote, 1) : -1;
    const value = quote ? (end < 0 ? '' : afterEq.slice(1, end)) : afterEq.split(/[\s>]/)[0];
    return value.trim().split(';')[0].trim() === 'application/ld+json';
  }
  return false;
}

/** Linear O(n) scan of `<script type="application/ld+json">...</script>` blocks with strict caps. */
function findJsonLdBlocks(html: string): string[] {
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const lower = bounded.toLowerCase();
  const blocks: string[] = [];
  let pos = 0;

  while (pos < lower.length && blocks.length < MAX_SCRIPT_BLOCKS) {
    const start = lower.indexOf('<script', pos);
    if (start < 0) break;
    const afterTag = lower[start + 7];
    if (afterTag && !/[\s/>]/.test(afterTag)) {
      pos = start + 7;
      continue;
    }
    const openEnd = bounded.indexOf('>', start + 7);
    if (openEnd < 0) break;
    const closeStart = lower.indexOf('</script', openEnd + 1);
    if (closeStart < 0) break;
    const closeEnd = bounded.indexOf('>', closeStart + 8);
    const attrs = bounded.slice(start + 7, openEnd);
    if (isJsonLdTag(attrs)) {
      const content = bounded.slice(openEnd + 1, closeStart).trim();
      if (content && content.length <= MAX_JSONLD_CHARS) {
        blocks.push(content);
      }
    }
    pos = closeEnd < 0 ? closeStart + 8 : closeEnd + 1;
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

interface Collector {
  facts: ExtractedFact[];
  evidence: string[];
}

function pushFact(
  collector: Collector,
  kind: ExtractedFact['kind'],
  name: string,
  raw: unknown,
): void {
  const value = cleanFactValue(raw);
  if (!value) return;
  collector.facts.push({ kind, name, value, source: 'json-ld' });
  collector.evidence.push(value);
}

function pushDateAndMaybeTime(
  collector: Collector,
  kind: ExtractedFact['kind'],
  dateName: string,
  raw: unknown,
  timeName?: string,
): void {
  const value = cleanFactValue(raw);
  if (!value) return;
  const iso = splitIsoDateTime(value);
  if (iso) {
    collector.facts.push({ kind, name: dateName, value: iso.date, source: 'json-ld' });
    collector.evidence.push(iso.date);
    if (timeName && iso.time) {
      collector.facts.push({ kind, name: timeName, value: iso.time, source: 'json-ld' });
      collector.evidence.push(iso.time);
    }
    return;
  }
  collector.facts.push({ kind, name: dateName, value, source: 'json-ld' });
  collector.evidence.push(value);
}

function extractParcelDelivery(node: JsonObject, collector: Collector): void {
  const carrier = stringOrName(node.carrier) ?? stringOrName(node.provider);
  if (carrier) pushFact(collector, 'shipping', 'carrier', carrier);
  const tracking = scalarString(node.trackingNumber);
  if (tracking) pushFact(collector, 'shipping', 'tracking number', tracking);
  const arrival = node.expectedArrivalUntil ?? node.expectedArrivalFrom ?? node.expectedArrival;
  if (typeof arrival === 'string') {
    pushDateAndMaybeTime(collector, 'shipping', 'arrival date', arrival);
  }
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
    const station = stringOrName(target.arrivalStation) ?? stringOrName(target.departureStation);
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

function extractReservation(node: JsonObject, collector: Collector): void {
  const target = isObject(node.reservationFor) ? node.reservationFor : undefined;
  const code =
    scalarString(target?.flightNumber) ??
    scalarString(node.flightNumber) ??
    scalarString(node.reservationNumber) ??
    scalarString(node.reservationId) ??
    scalarString(node.confirmationNumber);
  if (code) pushFact(collector, 'travel', 'flight or booking number', code);

  const when =
    target?.departureTime ??
    target?.startDate ??
    node.checkinDate ??
    node.checkinTime ??
    node.startDate;
  if (typeof when === 'string') {
    pushDateAndMaybeTime(collector, 'travel', 'date', when, 'time');
  }

  const place = reservationPlace(node, target);
  if (place) pushFact(collector, 'travel', 'place', place);
}

function amountFromPriceSpec(raw: unknown): string | undefined {
  if (typeof raw === 'string') return cleanFactValue(raw);
  if (typeof raw === 'number' && Number.isFinite(raw)) return cleanFactValue(String(raw));
  if (!isObject(raw)) return undefined;
  return scalarString(raw.price) ?? scalarString(raw.value) ?? scalarString(raw.amount);
}

function extractInvoice(node: JsonObject, collector: Collector): void {
  const amount =
    amountFromPriceSpec(node.totalPaymentDue) ?? amountFromPriceSpec(node.minimumPaymentDue);
  if (amount) pushFact(collector, 'bills', 'amount', amount);

  const due = node.paymentDueDate ?? node.paymentDue;
  if (typeof due === 'string') {
    pushDateAndMaybeTime(collector, 'bills', 'due date', due);
  }

  const payee =
    stringOrName(node.provider) ??
    stringOrName(node.broker) ??
    stringOrName(node.seller) ??
    stringOrName(node.merchant) ??
    stringOrName(node.organization);
  if (payee) pushFact(collector, 'bills', 'who to pay', payee);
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
  collector: Collector,
  state: { visited: number },
  depth: number,
): void {
  if (depth > MAX_DEPTH || state.visited >= MAX_NODES || value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (state.visited >= MAX_NODES) break;
      visitNode(entry, collector, state, depth + 1);
    }
    return;
  }
  if (!isObject(value)) return;
  state.visited += 1;

  const types = schemaTypes(value);
  if (types.includes('ParcelDelivery')) extractParcelDelivery(value, collector);
  if (types.some(t => RESERVATION_TYPES.has(t))) extractReservation(value, collector);
  if (types.includes('Invoice')) extractInvoice(value, collector);

  if (Array.isArray(value['@graph'])) {
    visitNode(value['@graph'], collector, state, depth + 1);
  }
  if (value.itemShipped || value.deliveryStatus || value.partOfOrder) {
    // Only walk nested objects that could carry embedded delivery/reservation nodes.
    if (isObject(value.partOfOrder)) visitNode(value.partOfOrder, collector, state, depth + 1);
  }
}

/** Extracts deterministic structured facts from `<script type="application/ld+json">` blocks in HTML. */
export function extractJsonLdFacts(html: string): {
  facts: ExtractedFact[];
  evidence: string[];
} {
  const collector: Collector = { facts: [], evidence: [] };
  if (!html) return collector;
  const blocks = findJsonLdBlocks(html);
  const state = { visited: 0 };
  for (const raw of blocks) {
    if (state.visited >= MAX_NODES) break;
    try {
      const parsed: unknown = JSON.parse(raw);
      visitNode(parsed, collector, state, 0);
    } catch {
      // Malformed JSON-LD is skipped silently.
    }
  }
  return collector;
}
