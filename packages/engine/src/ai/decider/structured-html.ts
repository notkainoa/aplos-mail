import {
  asciiLower,
  cleanFactValue,
  findClosingTag,
  findTagEnd,
  isTagBoundary,
  matchFactLabel,
  MAX_HTML_CHARS,
  MAX_OPEN_TAG_CHARS,
  MAX_TEXT_CHARS,
  scanTagAttrs,
  splitIsoDateTime,
  type ExtractedFact,
  type ExtractedKind,
} from './structured-guard';

/**
 * Bounded, linear-time HTML visible-text and structured-markup extractor.
 * Strips comments, `<script>`, `<style>` and hidden elements before scanning `<table>`
 * label/value rows, `<dl>` `<dt>`/`<dd>` pairs and schema.org `itemprop` markup. Never throws.
 */

const MAX_PAIRS = 64;
const MAX_CELL_HTML = 1024;

const ITEMPROP_MAP = new Map<string, { kind: ExtractedKind; name: string }>([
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

const BLOCK_END_TAGS = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dd']);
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

function parseTagHead(tagSlice: string): { tagName: string; attrText: string; closing: boolean } {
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

function isHiddenTagAttrs(attrText: string): boolean {
  if (!attrText.trim()) return false;
  for (const attr of scanTagAttrs(attrText)) {
    if (attr.name === 'hidden') return true;
    if (attr.name === 'style' && attr.value && isHiddenStyle(attr.value)) return true;
  }
  return false;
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
    const rawGt = findTagEnd(html, lt + 1, MAX_OPEN_TAG_CHARS * 2);
    const gt = rawGt < 0 ? html.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) return html.length;
    const head = parseTagHead(html.slice(lt + 1, gt));
    if (!head.closing && (head.tagName === 'script' || head.tagName === 'style')) {
      const close = findClosingTag(lower, head.tagName, gt + 1);
      pos = close ? close.end + 1 : html.length;
      continue;
    }
    if (head.tagName === tagName) {
      if (head.closing) {
        depth -= 1;
      } else if (!head.attrText.trimEnd().endsWith('/')) {
        depth += 1;
      }
    }
    pos = gt + 1;
  }
  return pos;
}

/**
 * Strips `<!-- comments -->`, `<script>`, `<style>`, and hidden elements (`hidden` attribute or
 * `display:none`/`visibility:hidden` inline styles) in linear O(n) time using 1:1 ASCII lowering.
 */
function stripInvisibleHtml(bounded: string): string {
  const lower = asciiLower(bounded);
  const chunks: string[] = [];
  let pos = 0;

  while (pos < bounded.length) {
    const lt = bounded.indexOf('<', pos);
    if (lt < 0) {
      chunks.push(bounded.slice(pos));
      break;
    }
    if (lt > pos) chunks.push(bounded.slice(pos, lt));

    if (bounded.startsWith('<!--', lt)) {
      const commentEnd = bounded.indexOf('-->', lt + 4);
      pos = commentEnd < 0 ? bounded.length : commentEnd + 3;
      chunks.push(' ');
      continue;
    }

    const rawGt = findTagEnd(bounded, lt + 1, MAX_OPEN_TAG_CHARS * 2);
    const gt = rawGt < 0 ? bounded.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) break;

    const head = parseTagHead(bounded.slice(lt + 1, gt));
    if (!head.closing && (head.tagName === 'script' || head.tagName === 'style')) {
      const close = findClosingTag(lower, head.tagName, gt + 1);
      pos = close ? close.end + 1 : bounded.length;
      chunks.push(' ');
      continue;
    }

    if (!head.closing && head.tagName && isHiddenTagAttrs(head.attrText)) {
      const selfClosing = VOID_TAGS.has(head.tagName) || head.attrText.trimEnd().endsWith('/');
      pos = selfClosing ? gt + 1 : skipHiddenSubtree(bounded, lower, head.tagName, gt + 1);
      chunks.push(' ');
      continue;
    }

    chunks.push(bounded.slice(lt, gt + 1));
    pos = gt + 1;
  }
  return chunks.join('');
}

/** Strips tags from already-cleaned HTML into normalized visible text in linear O(n) time. */
function stripTagsToText(cleanedHtml: string): string {
  const chunks: string[] = [];
  let pos = 0;

  while (pos < cleanedHtml.length) {
    const lt = cleanedHtml.indexOf('<', pos);
    if (lt < 0) {
      chunks.push(cleanedHtml.slice(pos));
      break;
    }
    if (lt > pos) chunks.push(cleanedHtml.slice(pos, lt));

    const rawGt = findTagEnd(cleanedHtml, lt + 1, MAX_OPEN_TAG_CHARS * 2);
    const gt = rawGt < 0 ? cleanedHtml.indexOf('>', lt + 1) : rawGt;
    if (gt < 0) break;

    const head = parseTagHead(cleanedHtml.slice(lt + 1, gt));
    if (head.tagName === 'br' || (head.closing && BLOCK_END_TAGS.has(head.tagName))) {
      chunks.push('\n');
    } else if (head.tagName === 'td' || head.tagName === 'th' || head.tagName === 'dt') {
      chunks.push(' ');
    }
    pos = gt + 1;
  }

  return decodeHtmlEntities(chunks.join(''))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

/** Strips `<script>`, `<style>`, comments, hidden elements and tags in linear O(n) time. */
export function stripHtmlToText(html: string): string {
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  return stripTagsToText(stripInvisibleHtml(bounded));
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

/** Finds the earliest opening tag `<tagName` with a valid boundary starting at `from`. */
function findOpeningTag(lower: string, tagName: string, from: number): number {
  const needle = `<${tagName}`;
  let pos = from;
  while (pos < lower.length) {
    const start = lower.indexOf(needle, pos);
    if (start < 0) return -1;
    if (isTagBoundary(lower[start + needle.length])) return start;
    pos = start + needle.length;
  }
  return -1;
}

/** Linear scan of a leaf row's paired inner contents (`<td>...</td>` or `<th>...</th>`). */
function scanCells(rowHtml: string): string[] {
  const lower = asciiLower(rowHtml);
  const cells: string[] = [];
  let pos = 0;
  while (pos < lower.length && cells.length < 4) {
    const td = findOpeningTag(lower, 'td', pos);
    const th = findOpeningTag(lower, 'th', pos);
    const start = td < 0 ? th : th < 0 ? td : Math.min(td, th);
    if (start < 0) break;
    const tag = start === td ? 'td' : 'th';
    const openEnd = findTagEnd(rowHtml, start + 3, MAX_OPEN_TAG_CHARS);
    if (openEnd < 0) break;
    const close = findClosingTag(lower, tag, openEnd + 1);
    if (!close) break;
    const inner = rowHtml.slice(openEnd + 1, Math.min(close.start, openEnd + 1 + MAX_CELL_HTML));
    cells.push(stripTagsToText(inner).replace(/\s+/g, ' ').trim());
    pos = close.end + 1;
  }
  return cells;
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

/** Extracts label/value pairs from leaf `<tr>` two-cell rows, descending past nested tables cleanly. */
function extractTablePairs(
  cleanedHtml: string,
  facts: ExtractedFact[],
  visibleFacts: ExtractedFact[],
): void {
  const lower = asciiLower(cleanedHtml);
  let pos = 0;
  let scanned = 0;
  while (pos < lower.length && scanned < MAX_PAIRS) {
    const start = findOpeningTag(lower, 'tr', pos);
    if (start < 0) break;
    const openEnd = findTagEnd(cleanedHtml, start + 3, MAX_OPEN_TAG_CHARS);
    if (openEnd < 0) {
      pos = start + 3;
      continue;
    }
    const close = findClosingTag(lower, 'tr', openEnd + 1);
    if (!close) break;

    // Skip outer layout rows containing nested tables or rows; descend into the inner row.
    const nestedTr = findOpeningTag(lower, 'tr', openEnd + 1);
    const nestedTable = findOpeningTag(lower, 'table', openEnd + 1);
    if (
      (nestedTr >= 0 && nestedTr < close.start) ||
      (nestedTable >= 0 && nestedTable < close.start)
    ) {
      pos = nestedTr >= 0 && nestedTr < close.start ? nestedTr : nestedTable + 6;
      continue;
    }

    const rowHtml = cleanedHtml.slice(
      openEnd + 1,
      Math.min(close.start, openEnd + 1 + MAX_CELL_HTML * 2),
    );
    const cells = scanCells(rowHtml);
    if (cells.length === 2 && cells[0] && cells[1]) {
      scanned += 1;
      addLabelValueFact(facts, visibleFacts, cells[0], cells[1]);
    }
    pos = close.end + 1;
  }
}

/** Extracts label/value pairs from `<dt>...</dt><dd>...</dd>` definition lists in linear time. */
function extractDefinitionPairs(
  cleanedHtml: string,
  facts: ExtractedFact[],
  visibleFacts: ExtractedFact[],
): void {
  const lower = asciiLower(cleanedHtml);
  let pos = 0;
  let scanned = 0;
  while (pos < lower.length && scanned < MAX_PAIRS) {
    const dtStart = findOpeningTag(lower, 'dt', pos);
    if (dtStart < 0) break;
    const dtOpenEnd = findTagEnd(cleanedHtml, dtStart + 3, MAX_OPEN_TAG_CHARS);
    if (dtOpenEnd < 0) {
      pos = dtStart + 3;
      continue;
    }
    const dtClose = findClosingTag(lower, 'dt', dtOpenEnd + 1);
    if (!dtClose) break;
    const ddStart = findOpeningTag(lower, 'dd', dtClose.end + 1);
    if (ddStart < 0 || ddStart - dtClose.end > 64) {
      pos = dtClose.end + 1;
      continue;
    }
    const ddOpenEnd = findTagEnd(cleanedHtml, ddStart + 3, MAX_OPEN_TAG_CHARS);
    if (ddOpenEnd < 0) {
      pos = ddStart + 3;
      continue;
    }
    const ddClose = findClosingTag(lower, 'dd', ddOpenEnd + 1);
    if (!ddClose) break;
    const label = stripTagsToText(
      cleanedHtml.slice(dtOpenEnd + 1, Math.min(dtClose.start, dtOpenEnd + 256)),
    );
    const value = stripTagsToText(
      cleanedHtml.slice(ddOpenEnd + 1, Math.min(ddClose.start, ddOpenEnd + 512)),
    );
    if (label && value) {
      scanned += 1;
      addLabelValueFact(facts, visibleFacts, label, value);
    }
    pos = ddClose.end + 1;
  }
}

/**
 * Extracts known schema.org microdata `itemprop="..."` values only from real HTML tags.
 * Invisible `<meta>`/`<link>` tags never enter `visibleFacts` and can never backstop briefs.
 */
function extractMicrodata(
  cleanedHtml: string,
  facts: ExtractedFact[],
  visibleFacts: ExtractedFact[],
): void {
  const lower = asciiLower(cleanedHtml);
  let pos = 0;
  let scanned = 0;
  while (pos < lower.length && scanned < MAX_PAIRS) {
    const idx = lower.indexOf('itemprop', pos);
    if (idx < 0) break;
    const lt = cleanedHtml.lastIndexOf('<', idx);
    if (lt < 0 || idx - lt > MAX_OPEN_TAG_CHARS) {
      pos = idx + 8;
      continue;
    }
    const first = cleanedHtml[lt + 1];
    if (!first || first === '/' || first === '!' || first === '?') {
      pos = idx + 8;
      continue;
    }
    const gt = findTagEnd(cleanedHtml, lt + 1, MAX_OPEN_TAG_CHARS);
    if (gt < 0 || gt < idx) {
      pos = idx + 8;
      continue;
    }

    const head = parseTagHead(cleanedHtml.slice(lt + 1, gt));
    const prop = readAttr(head.attrText, 'itemprop');
    const mapped = prop ? ITEMPROP_MAP.get(asciiLower(prop.trim())) : undefined;
    if (mapped) {
      scanned += 1;
      const isInvisibleTag = head.tagName === 'meta' || head.tagName === 'link';
      if (isInvisibleTag) {
        const raw = readAttr(head.attrText, 'content');
        if (raw) pushMappedValue(facts, mapped, raw);
      } else {
        const close = findClosingTag(lower, head.tagName, gt + 1);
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
    pos = gt + 1;
  }
}

/** Extracts visible text and structured HTML table/list/microdata facts without regex backtracking. */
export function extractHtmlFacts(html: string): {
  facts: ExtractedFact[];
  visibleFacts: ExtractedFact[];
  visibleText: string;
} {
  if (!html) return { facts: [], visibleFacts: [], visibleText: '' };
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const cleanedHtml = stripInvisibleHtml(bounded);
  const facts: ExtractedFact[] = [];
  const visibleFacts: ExtractedFact[] = [];
  extractTablePairs(cleanedHtml, facts, visibleFacts);
  extractDefinitionPairs(cleanedHtml, facts, visibleFacts);
  extractMicrodata(cleanedHtml, facts, visibleFacts);
  const visibleText = stripTagsToText(cleanedHtml);
  return { facts, visibleFacts, visibleText };
}
