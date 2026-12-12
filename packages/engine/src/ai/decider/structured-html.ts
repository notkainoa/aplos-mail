import {
  asciiLower,
  cleanFactValue,
  findClosingTag,
  findClosingTagEnd,
  hasInjectionMarker,
  matchesLowerTag,
  matchFactLabel,
  MAX_HTML_CHARS,
  MAX_LINK_LABEL_LEN,
  MAX_LINKS,
  MAX_OPEN_TAG_CHARS,
  MAX_TEXT_CHARS,
  parseTagHead,
  readTagHeadName,
  scanTagAttrs,
  splitIsoDateTime,
  type ExtractedFact,
  type ExtractedKind,
  type ExtractedLink,
} from './structured-guard';
import { safeRecordActionUrl } from '../record';

/**
 * Bounded, linear-time HTML visible-text and structured-markup extractor.
 * Strips comments, `<script>`, `<style>` and hidden elements before scanning `<table>`
 * label/value rows, `<dl>` `<dt>`/`<dd>` pairs and schema.org `itemprop` markup. Never throws.
 */

const MAX_PAIRS = 64;
const MAX_CELL_HTML = 1024;
const OPEN_TAG_LIMIT = MAX_OPEN_TAG_CHARS;
const OPEN_TAG_SCAN = MAX_OPEN_TAG_CHARS * 2;

const ITEMPROP_MAP = new Map<string, { kind: ExtractedKind; name: string }>([
  ['carrier', { kind: 'shipping', name: 'carrier' }],
  ['trackingnumber', { kind: 'shipping', name: 'tracking number' }],
  ['expectedarrivaluntil', { kind: 'shipping', name: 'arrival date' }],
  ['expectedarrivalfrom', { kind: 'shipping', name: 'arrival date' }],
  ['expectedarrival', { kind: 'shipping', name: 'arrival date' }],
  ['flightnumber', { kind: 'travel', name: 'flight or booking number' }],
  ['reservationnumber', { kind: 'travel', name: 'flight or booking number' }],
  ['reservationid', { kind: 'travel', name: 'flight or booking number' }],
  ['confirmationnumber', { kind: 'travel', name: 'flight or booking number' }],
  ['departuretime', { kind: 'travel', name: 'date' }],
  ['checkindate', { kind: 'travel', name: 'date' }],
  ['paymentduedate', { kind: 'bills', name: 'due date' }],
  ['totalpaymentdue', { kind: 'bills', name: 'amount' }],
]);

const NAMED_ENTITIES = new Map<string, string>([
  ['nbsp', ' '],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['euro', '€'],
  ['pound', '£'],
  ['yen', '¥'],
]);

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/** Decodes common named and valid numeric HTML entities cleanly without matching malformed sequences. */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (full, body: string) => {
    const lower = asciiLower(body);
    const named = NAMED_ENTITIES.get(lower);
    if (named !== undefined) return named;
    if (lower.startsWith('#')) {
      const isHex = lower.startsWith('#x');
      const code = Number.parseInt(lower.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (code === 10) return '\n';
      if (code === 9 || code === 13) return ' ';
      if (
        !Number.isFinite(code) ||
        code < 32 ||
        code === 127 ||
        (code >= 0xd800 && code <= 0xdfff) ||
        code > 0x10ffff
      ) {
        return '';
      }
      return String.fromCodePoint(code);
    }
    return full;
  });
}

/** Strips CSS `/* ... *\/` comments from a bounded inline style attribute in linear time. */
function stripCssComments(style: string): string {
  let out = '';
  let pos = 0;
  while (pos < style.length) {
    const start = style.indexOf('/*', pos);
    if (start < 0) {
      out += style.slice(pos);
      break;
    }
    out += style.slice(pos, start);
    const end = style.indexOf('*/', start + 2);
    if (end < 0) break;
    out += ' ';
    pos = end + 2;
  }
  return out;
}

function isHiddenStyle(rawStyle: string): boolean {
  const decoded = decodeHtmlEntities(rawStyle.slice(0, MAX_OPEN_TAG_CHARS));
  const cleaned = stripCssComments(decoded);
  return (
    /(?:^|;)\s{0,16}display\s{0,16}:\s{0,16}none\b/i.test(cleaned) ||
    /(?:^|;)\s{0,16}visibility\s{0,16}:\s{0,16}hidden\b/i.test(cleaned)
  );
}

function isHiddenTagAttrs(attrText: string): boolean {
  if (!attrText.trim()) return false;
  for (const attr of scanTagAttrs(attrText)) {
    if (attr.name === 'hidden') return true;
    if (attr.name === 'style' && attr.value && isHiddenStyle(attr.value)) return true;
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

/** Advances past a hidden element's entire subtree in linear O(n) time, respecting nesting and comments. */
function skipHiddenSubtree(html: string, lower: string, tagName: string, from: number): number {
  let depth = 1;
  let pos = from;
  while (pos < html.length && depth > 0) {
    const lt = html.indexOf('<', pos);
    if (lt < 0) return html.length;
    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      pos = commentEnd < 0 ? html.length : commentEnd + 3;
      continue;
    }
    const rawGt = scanTagEnd(html, lt + 1, OPEN_TAG_SCAN);
    const gt = rawGt < 0 ? html.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) return html.length;
    const head = readTagHeadName(lower, lt + 1, gt);
    if (!head.closing && (head.tagName === 'script' || head.tagName === 'style')) {
      const closeEnd = findClosingTagEnd(lower, `</${head.tagName}`, gt + 1);
      pos = closeEnd < 0 ? html.length : closeEnd + 1;
      continue;
    }
    if (head.tagName === tagName) {
      if (head.closing) {
        depth -= 1;
      } else if (!VOID_TAGS.has(head.tagName)) {
        depth += 1;
      }
    }
    pos = gt + 1;
  }
  return pos;
}

function pushSpaceChunk(chunks: string[]): void {
  if (chunks[chunks.length - 1] !== ' ') chunks.push(' ');
}

function hasInvisibleCandidates(bounded: string, lower: string): boolean {
  if (!bounded.includes('<')) return false;
  return (
    lower.includes('<!--') ||
    lower.includes('script') ||
    lower.includes('style') ||
    lower.includes('hidden')
  );
}

/** Returns the index after a stripped `<script>`, `<style>`, or hidden subtree, or -1 if kept. */
function skipInvisibleOpenTag(
  bounded: string,
  lower: string,
  nameStart: number,
  nameEnd: number,
  gt: number,
): number {
  if (matchesLowerTag(lower, nameStart, nameEnd, 'script')) {
    const closeEnd = findClosingTagEnd(lower, '</script', gt + 1);
    return closeEnd < 0 ? bounded.length : closeEnd + 1;
  }
  if (matchesLowerTag(lower, nameStart, nameEnd, 'style')) {
    const closeEnd = findClosingTagEnd(lower, '</style', gt + 1);
    return closeEnd < 0 ? bounded.length : closeEnd + 1;
  }
  if (nameEnd > nameStart && nameEnd < gt && isHiddenTagAttrs(bounded.slice(nameEnd, gt))) {
    const tagName = lower.slice(nameStart, nameEnd);
    return VOID_TAGS.has(tagName) ? gt + 1 : skipHiddenSubtree(bounded, lower, tagName, gt + 1);
  }
  return -1;
}

/**
 * Strips `<!-- comments -->`, `<script>`, `<style>`, and hidden elements (`hidden` attribute or
 * `display:none`/`visibility:hidden` inline styles) in linear O(n) time using 1:1 ASCII lowering.
 */
function stripInvisibleHtml(bounded: string): { cleanedHtml: string; lower: string } {
  const lower = asciiLower(bounded);
  if (!hasInvisibleCandidates(bounded, lower)) return { cleanedHtml: bounded, lower };
  const hasQuotes = bounded.includes('"') || bounded.includes("'");
  const chunks: string[] = [];
  let copyFrom = 0;
  let pos = 0;

  while (pos < bounded.length) {
    const lt = bounded.indexOf('<', pos);
    if (lt < 0) break;

    if (bounded.startsWith('<!--', lt)) {
      if (lt > copyFrom) chunks.push(bounded.slice(copyFrom, lt));
      const commentEnd = bounded.indexOf('-->', lt + 4);
      pos = commentEnd < 0 ? bounded.length : commentEnd + 3;
      copyFrom = pos;
      pushSpaceChunk(chunks);
      continue;
    }

    const rawGt = hasQuotes
      ? scanTagEnd(bounded, lt + 1, OPEN_TAG_SCAN)
      : fastTagEnd(bounded, lt + 1, OPEN_TAG_SCAN);
    const gt = rawGt < 0 ? bounded.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) {
      if (lt > copyFrom) chunks.push(bounded.slice(copyFrom, lt));
      copyFrom = bounded.length;
      break;
    }

    let i = lt + 1;
    while (i < gt && lower.charCodeAt(i) <= 32) i += 1;
    if (i < gt && lower.charCodeAt(i) !== 47) {
      const nameEnd = skipTagName(lower, i, gt);
      const skippedTo = skipInvisibleOpenTag(bounded, lower, i, nameEnd, gt);
      if (skippedTo >= 0) {
        if (lt > copyFrom) chunks.push(bounded.slice(copyFrom, lt));
        pos = skippedTo;
        copyFrom = pos;
        pushSpaceChunk(chunks);
        continue;
      }
    }

    pos = gt + 1;
  }

  if (chunks.length === 0 && copyFrom === 0) return { cleanedHtml: bounded, lower };
  if (copyFrom < bounded.length) chunks.push(bounded.slice(copyFrom));
  const cleanedHtml = chunks.join('');
  return { cleanedHtml, lower: asciiLower(cleanedHtml) };
}

function isTwoCharBlockClose(c0: number, c1: number): boolean {
  if (c0 === 116) return c1 === 114; // tr
  if (c0 === 108) return c1 === 105; // li
  if (c0 === 100) return c1 === 116 || c1 === 100; // dt, dd
  return c0 === 104 && c1 >= 49 && c1 <= 54; // h1..h6
}

function isTwoCharSpaceTag(c0: number, c1: number): boolean {
  if (c0 === 116) return c1 === 100 || c1 === 104; // td, th
  return c0 === 100 && c1 === 116; // dt
}

/** Classifies a tag's visible-text separator without allocating tag-name substrings. */
function tagTextSeparator(
  lower: string,
  nameStart: number,
  nameEnd: number,
  closing: boolean,
): '\n' | ' ' | '' {
  const nlen = nameEnd - nameStart;
  if (nlen === 2) {
    const c0 = lower.charCodeAt(nameStart);
    const c1 = lower.charCodeAt(nameStart + 1);
    if (c0 === 98 && c1 === 114) return '\n'; // br
    if (closing && isTwoCharBlockClose(c0, c1)) return '\n';
    return isTwoCharSpaceTag(c0, c1) ? ' ' : '';
  }
  if (!closing) return '';
  if (nlen === 1 && lower.charCodeAt(nameStart) === 112) return '\n'; // p
  if (nlen === 3) {
    return lower.charCodeAt(nameStart) === 100 &&
      lower.charCodeAt(nameStart + 1) === 105 &&
      lower.charCodeAt(nameStart + 2) === 118
      ? '\n'
      : '';
  }
  return '';
}

function finalizeVisibleText(rawText: string): string {
  const decoded = decodeHtmlEntities(rawText);
  if (!/[\t\f\v\n]| {2}/.test(decoded)) return decoded.trim().slice(0, MAX_TEXT_CHARS);
  return decoded
    .replace(/[ \t\f\v]{2,}|[\t\f\v]/g, ' ')
    .replace(/ \n ?|\n /g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

function nextPendingSep(current: 0 | 1 | 2, sep: '\n' | ' ' | ''): 0 | 1 | 2 {
  if (sep === '\n') return 2;
  if (sep === ' ' && current === 0) return 1;
  return current;
}

function skipWsUpTo(text: string, start: number, end: number): number {
  let i = start;
  while (i < end && text.charCodeAt(i) <= 32) i += 1;
  return i;
}

/** Single-pass tag stripper that optionally feeds structured HTML extractors without a second pass. */
function scanCleanedHtml(cleanedHtml: string, lower: string, ctx?: HtmlScanContext): string {
  const firstLt = cleanedHtml.indexOf('<');
  if (firstLt < 0) return finalizeVisibleText(cleanedHtml);
  const hasQuotes = cleanedHtml.includes('"') || cleanedHtml.includes("'");
  let out = '';
  let pos = 0;
  let hasText = false;
  let pendingSep: 0 | 1 | 2 = 0;

  while (pos < cleanedHtml.length) {
    const lt = pos === 0 ? firstLt : cleanedHtml.indexOf('<', pos);
    if (lt < 0) {
      if (hasText && pendingSep !== 0) out += pendingSep === 2 ? '\n' : ' ';
      out += cleanedHtml.slice(pos);
      break;
    }
    if (lt > pos) {
      if (hasText && pendingSep !== 0) out += pendingSep === 2 ? '\n' : ' ';
      out += cleanedHtml.slice(pos, lt);
      hasText = true;
      pendingSep = 0;
    }

    const rawGt = hasQuotes
      ? scanTagEnd(cleanedHtml, lt + 1, OPEN_TAG_SCAN)
      : fastTagEnd(cleanedHtml, lt + 1, OPEN_TAG_SCAN);
    const gt = rawGt < 0 ? cleanedHtml.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) break;

    let i = skipWsUpTo(lower, lt + 1, gt);
    const closing = i < gt && lower.charCodeAt(i) === 47;
    if (closing) i = skipWsUpTo(lower, i + 1, gt);
    const nameStart = i;
    const nameEnd = skipTagName(lower, nameStart, gt);

    pendingSep = nextPendingSep(pendingSep, tagTextSeparator(lower, nameStart, nameEnd, closing));
    if (ctx && rawGt >= 0 && gt - lt <= OPEN_TAG_LIMIT) {
      stepStructuredTag(ctx, cleanedHtml, lower, lt, gt, nameStart, nameEnd, closing);
    }
    pos = gt + 1;
  }

  return finalizeVisibleText(out);
}

/** Strips tags from already-cleaned HTML into normalized visible text in linear O(n) time. */
function stripTagsToText(cleanedHtml: string, preLower?: string): string {
  const firstLt = cleanedHtml.indexOf('<');
  if (firstLt < 0) return finalizeVisibleText(cleanedHtml);
  return scanCleanedHtml(cleanedHtml, preLower ?? asciiLower(cleanedHtml));
}

/** Strips `<script>`, `<style>`, comments, hidden elements and tags in linear O(n) time. */
export function stripHtmlToText(html: string): string {
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const { cleanedHtml, lower } = stripInvisibleHtml(bounded);
  return stripTagsToText(cleanedHtml, lower);
}

/** Validates that a cell/markup value looks plausible for its fact slot before accepting it. */
function plausibleHtmlValue(name: string, value: string): boolean {
  if (name === 'tracking number')
    return /\d/.test(value) && value.length >= 5 && value.length <= 40;
  if (name === 'amount') return /\d/.test(value) && value.length <= 32;
  if (name === 'code') return /^[A-Z0-9][A-Z0-9 -]{2,11}$/i.test(value) && /\d/.test(value);
  if (name === 'flight or booking number') return /^[A-Z0-9][A-Z0-9 -]{2,20}$/i.test(value);
  if (name === 'time') return /\d{1,2}:\d{2}/.test(value);
  return true;
}

/** Reads an attribute value from a single tag attribute slice (case-insensitive, quote-aware). */
function readAttr(attrText: string, attrName: string): string | undefined {
  const target = asciiLower(attrName);
  for (const attr of scanTagAttrs(attrText)) {
    if (attr.name === target && attr.value !== undefined) {
      return decodeHtmlEntities(attr.value);
    }
  }
  return undefined;
}

function pushMappedValue(
  target: ExtractedFact[],
  mapped: { kind: ExtractedKind; name: string },
  rawValue: string,
): void {
  const cleaned = cleanFactValue(rawValue);
  if (!cleaned || !plausibleHtmlValue(mapped.name, cleaned)) return;
  if (mapped.name === 'date' || mapped.name === 'arrival date' || mapped.name === 'due date') {
    const iso = splitIsoDateTime(cleaned);
    if (iso) {
      target.push({ kind: mapped.kind, name: mapped.name, value: iso.date, source: 'html' });
      if (mapped.kind === 'travel' && iso.time) {
        target.push({ kind: 'travel', name: 'time', value: iso.time, source: 'html' });
      }
      return;
    }
  }
  target.push({ kind: mapped.kind, name: mapped.name, value: cleaned, source: 'html' });
}

function addLabelValueFact(
  facts: ExtractedFact[],
  visibleFacts: ExtractedFact[],
  label: string,
  rawValue: string,
): void {
  const mapped = matchFactLabel(label);
  if (!mapped) return;
  const added: ExtractedFact[] = [];
  pushMappedValue(added, mapped, rawValue);
  facts.push(...added);
  visibleFacts.push(...added);
}

interface TableScanState {
  scanned: number;
  inRow: boolean;
  cellTag: 0 | 1 | 2; // 0=none, 1=td, 2=th
  cellStart: number;
  cellCount: number;
  c0Start: number;
  c0End: number;
  c1Start: number;
  c1End: number;
  facts: ExtractedFact[];
  visible: ExtractedFact[];
}

interface DefScanState {
  scanned: number;
  dtStart: number;
  lastDtStart: number;
  lastDtEnd: number;
  lastDtCloseEnd: number;
  ddStart: number;
  facts: ExtractedFact[];
  visible: ExtractedFact[];
}

function stepTableScan(
  state: TableScanState,
  cleanedHtml: string,
  lower: string,
  lt: number,
  gt: number,
  nameStart: number,
  nameEnd: number,
  closing: boolean,
): void {
  if (state.scanned >= MAX_PAIRS || lower.charCodeAt(nameStart) !== 116) return; // 't'
  const nlen = nameEnd - nameStart;
  if (nlen === 5) {
    if (!closing && lower.startsWith('table', nameStart)) {
      state.inRow = false;
      state.cellTag = 0;
      state.cellStart = -1;
      state.cellCount = 0;
    }
    return;
  }
  if (nlen !== 2) return;
  const c1 = lower.charCodeAt(nameStart + 1);
  if (c1 === 114) {
    // tr / /tr
    if (!closing) {
      state.inRow = true;
    } else if (state.inRow && state.cellTag === 0 && state.cellCount === 2) {
      const label = stripTagsToText(cleanedHtml.slice(state.c0Start, state.c0End))
        .replace(/\s+/g, ' ')
        .trim();
      const value = stripTagsToText(cleanedHtml.slice(state.c1Start, state.c1End))
        .replace(/\s+/g, ' ')
        .trim();
      if (label && value) {
        state.scanned += 1;
        addLabelValueFact(state.facts, state.visible, label, value);
      }
      state.inRow = false;
    } else {
      state.inRow = false;
    }
    state.cellTag = 0;
    state.cellStart = -1;
    state.cellCount = 0;
    return;
  }
  if (!state.inRow || (c1 !== 100 && c1 !== 104)) return; // 'd' | 'h'
  const tagId: 1 | 2 = c1 === 100 ? 1 : 2;
  if (!closing) {
    if (state.cellTag === 0) {
      state.cellTag = tagId;
      state.cellStart = gt + 1;
    }
  } else if (state.cellTag === tagId && state.cellStart >= 0) {
    const end = Math.min(lt, state.cellStart + MAX_CELL_HTML);
    if (state.cellCount === 0) {
      state.c0Start = state.cellStart;
      state.c0End = end;
    } else if (state.cellCount === 1) {
      state.c1Start = state.cellStart;
      state.c1End = end;
    }
    state.cellCount += 1;
    state.cellTag = 0;
    state.cellStart = -1;
  }
}

function stepDefScan(
  state: DefScanState,
  cleanedHtml: string,
  lower: string,
  lt: number,
  gt: number,
  nameStart: number,
  nameEnd: number,
  closing: boolean,
): void {
  if (state.scanned >= MAX_PAIRS) return;
  if (!closing && matchesLowerTag(lower, nameStart, nameEnd, 'dt')) {
    state.dtStart = gt + 1;
    state.lastDtStart = -1;
    state.ddStart = -1;
  } else if (closing && matchesLowerTag(lower, nameStart, nameEnd, 'dt')) {
    if (state.dtStart >= 0) {
      state.lastDtStart = state.dtStart;
      state.lastDtEnd = lt;
      state.lastDtCloseEnd = gt;
      state.dtStart = -1;
      state.ddStart = -1;
    }
  } else if (!closing && matchesLowerTag(lower, nameStart, nameEnd, 'dd')) {
    if (state.ddStart < 0 && state.lastDtStart >= 0 && lt - state.lastDtCloseEnd <= 64) {
      state.ddStart = gt + 1;
    } else if (state.ddStart < 0) {
      state.lastDtStart = -1;
    }
  } else if (closing && matchesLowerTag(lower, nameStart, nameEnd, 'dd')) {
    if (state.lastDtStart >= 0 && state.ddStart >= 0) {
      const label = stripTagsToText(
        cleanedHtml.slice(state.lastDtStart, Math.min(state.lastDtEnd, state.lastDtStart + 256)),
      );
      const value = stripTagsToText(
        cleanedHtml.slice(state.ddStart, Math.min(lt, state.ddStart + 512)),
      );
      if (label && value) {
        state.scanned += 1;
        addLabelValueFact(state.facts, state.visible, label, value);
      }
      state.lastDtStart = -1;
      state.ddStart = -1;
    }
  }
}

function readMicrodataAttrValue(tagName: string, attrText: string): string | undefined {
  if (tagName === 'time') return readAttr(attrText, 'datetime');
  if (tagName === 'data') return readAttr(attrText, 'value');
  return undefined;
}

function stepMicrodataTag(
  cleanedHtml: string,
  lower: string,
  lt: number,
  gt: number,
  facts: ExtractedFact[],
  visibleFacts: ExtractedFact[],
): boolean {
  const first = cleanedHtml[lt + 1];
  if (!first || first === '/' || first === '!' || first === '?' || gt - lt <= 9) return false;
  if (!lower.slice(lt + 1, gt).includes('itemprop')) return false;
  const head = parseTagHead(cleanedHtml.slice(lt + 1, gt));
  const prop = readAttr(head.attrText, 'itemprop');
  const mapped = prop ? ITEMPROP_MAP.get(asciiLower(prop.trim())) : undefined;
  if (!mapped) return false;

  const isInvisibleTag = head.tagName === 'meta' || head.tagName === 'link';
  if (isInvisibleTag) {
    const raw = readAttr(head.attrText, 'content');
    if (raw) pushMappedValue(facts, mapped, raw);
  } else {
    const attrValue = readMicrodataAttrValue(head.tagName, head.attrText);
    if (attrValue) {
      pushMappedValue(facts, mapped, attrValue);
    } else {
      const close = findClosingTag(lower, head.tagName, gt + 1, gt + 512);
      if (close && close.start - gt <= 512) {
        const raw = stripTagsToText(cleanedHtml.slice(gt + 1, close.start));
        if (raw) {
          const added: ExtractedFact[] = [];
          pushMappedValue(added, mapped, raw);
          facts.push(...added);
          visibleFacts.push(...added);
        }
      }
    }
  }
  return true;
}

interface HtmlScanContext {
  hasTr: boolean;
  hasDtDd: boolean;
  hasItemprop: boolean;
  hasLinks: boolean;
  table: TableScanState;
  def: DefScanState;
  microFacts: ExtractedFact[];
  microVisible: ExtractedFact[];
  microScanned: number;
  links: ExtractedLink[];
  seenUrls: Set<string>;
}

function createHtmlScanContext(lower: string): HtmlScanContext | undefined {
  const hasTr = lower.includes('<tr');
  const hasDtDd = lower.includes('<dt') && lower.includes('<dd');
  const hasItemprop = lower.includes('itemprop');
  const hasLinks = lower.includes('<a');
  if (!hasTr && !hasDtDd && !hasItemprop && !hasLinks) return undefined;
  return {
    hasTr,
    hasDtDd,
    hasItemprop,
    hasLinks,
    table: {
      scanned: 0,
      inRow: false,
      cellTag: 0,
      cellStart: -1,
      cellCount: 0,
      c0Start: 0,
      c0End: 0,
      c1Start: 0,
      c1End: 0,
      facts: [],
      visible: [],
    },
    def: {
      scanned: 0,
      dtStart: -1,
      lastDtStart: -1,
      lastDtEnd: -1,
      lastDtCloseEnd: -1,
      ddStart: -1,
      facts: [],
      visible: [],
    },
    microFacts: [],
    microVisible: [],
    microScanned: 0,
    links: [],
    seenUrls: new Set<string>(),
  };
}

function stepStructuredTag(
  ctx: HtmlScanContext,
  cleanedHtml: string,
  lower: string,
  lt: number,
  gt: number,
  nameStart: number,
  nameEnd: number,
  closing: boolean,
): void {
  if (ctx.hasTr) {
    stepTableScan(ctx.table, cleanedHtml, lower, lt, gt, nameStart, nameEnd, closing);
  }
  if (ctx.hasDtDd) {
    stepDefScan(ctx.def, cleanedHtml, lower, lt, gt, nameStart, nameEnd, closing);
  }
  if (ctx.hasItemprop && !closing && ctx.microScanned < MAX_PAIRS) {
    if (stepMicrodataTag(cleanedHtml, lower, lt, gt, ctx.microFacts, ctx.microVisible)) {
      ctx.microScanned += 1;
    }
  }
  if (ctx.hasLinks && !closing && ctx.links.length < MAX_LINKS) {
    if (matchesLowerTag(lower, nameStart, nameEnd, 'a')) {
      stepLinkTag(ctx, cleanedHtml, lower, nameEnd, gt);
    }
  }
}

const SKIP_LINK_LABEL =
  /\b(unsubscribe|opt[- ]?out|email preferences|manage preferences|view in browser|view online|web version|privacy policy|terms of (service|use)|cookie policy)\b/i;
const SKIP_LINK_URL = /\b(unsubscribe|optout|opt-out|list-manage\.com\/unsubscribe)\b/i;

function cleanLinkLabel(raw: string, url: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text && !hasInjectionMarker(text)) return text.slice(0, MAX_LINK_LABEL_LEN);
  try {
    return new URL(url).hostname.replace(/^www\./, '').slice(0, MAX_LINK_LABEL_LEN);
  } catch {
    return '';
  }
}

/** Quote-aware single-tag `<a>` link extraction called from `scanCleanedHtml` so attribute values never spoof tags. */
function stepLinkTag(
  ctx: HtmlScanContext,
  cleanedHtml: string,
  lower: string,
  nameEnd: number,
  gt: number,
): void {
  const attrs = cleanedHtml.slice(nameEnd, gt);
  let href: string | undefined;
  for (const attr of scanTagAttrs(attrs)) {
    if (attr.name === 'href' && attr.value) {
      href = decodeHtmlEntities(attr.value);
      break;
    }
  }
  const url = safeRecordActionUrl(href);
  if (!url || ctx.seenUrls.has(url) || SKIP_LINK_URL.test(url)) return;
  const close = findClosingTag(lower, 'a', gt + 1, gt + 1 + 1024);
  const inner = close ? stripTagsToText(cleanedHtml.slice(gt + 1, close.start)) : '';
  const label = cleanLinkLabel(inner, url);
  if (!label || SKIP_LINK_LABEL.test(label)) return;
  ctx.seenUrls.add(url);
  ctx.links.push({ label, url });
}

/** Extracts visible text, structured HTML table/list/microdata facts and safe `https://` links in a single linear pass. */
export function extractHtmlFacts(html: string): {
  facts: ExtractedFact[];
  visibleFacts: ExtractedFact[];
  visibleText: string;
  links: ExtractedLink[];
} {
  if (!html) return { facts: [], visibleFacts: [], visibleText: '', links: [] };
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const { cleanedHtml, lower } = stripInvisibleHtml(bounded);
  if (!cleanedHtml.includes('<')) {
    return {
      facts: [],
      visibleFacts: [],
      visibleText: finalizeVisibleText(cleanedHtml),
      links: [],
    };
  }
  const ctx = createHtmlScanContext(lower);
  const visibleText = scanCleanedHtml(cleanedHtml, lower, ctx);
  if (!ctx) return { facts: [], visibleFacts: [], visibleText, links: [] };
  return {
    facts: [...ctx.table.facts, ...ctx.def.facts, ...ctx.microFacts],
    visibleFacts: [...ctx.table.visible, ...ctx.def.visible, ...ctx.microVisible],
    visibleText,
    links: ctx.links,
  };
}
