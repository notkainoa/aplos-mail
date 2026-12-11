import {
  cleanFactValue,
  matchFactLabel,
  MAX_HTML_CHARS,
  MAX_TEXT_CHARS,
  splitIsoDateTime,
  type ExtractedFact,
  type ExtractedKind,
} from './structured-guard';

/**
 * Bounded, linear-time HTML visible-text and structured-markup extractor.
 * Parses `<table>` label/value rows, `<dl>` `<dt>`/`<dd>` pairs and schema.org `itemprop`
 * markup without DOM or regex backtracking. Never throws.
 */

const MAX_PAIRS = 64;
const MAX_CELL_HTML = 1024;

const ITEMPROP_MAP: Readonly<Record<string, { kind: ExtractedKind; name: string }>> = {
  trackingnumber: { kind: 'shipping', name: 'tracking number' },
  expectedarrivaluntil: { kind: 'shipping', name: 'arrival date' },
  expectedarrivalfrom: { kind: 'shipping', name: 'arrival date' },
  expectedarrival: { kind: 'shipping', name: 'arrival date' },
  flightnumber: { kind: 'travel', name: 'flight or booking number' },
  reservationnumber: { kind: 'travel', name: 'flight or booking number' },
  reservationid: { kind: 'travel', name: 'flight or booking number' },
  confirmationnumber: { kind: 'travel', name: 'flight or booking number' },
  departuretime: { kind: 'travel', name: 'date' },
  checkindate: { kind: 'travel', name: 'date' },
  paymentduedate: { kind: 'bills', name: 'due date' },
  totalpaymentdue: { kind: 'bills', name: 'amount' },
};

const BLOCK_END_TAGS = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dd']);

/** Decodes common named and numeric HTML entities cleanly. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower === 'nbsp') return ' ';
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return full;
  });
}

/** Strips `<script>`, `<style>`, comments and tags in linear O(n) time, returning visible text. */
export function stripHtmlToText(html: string): string {
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const lower = bounded.toLowerCase();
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
      const end = bounded.indexOf('-->', lt + 4);
      pos = end < 0 ? bounded.length : end + 3;
      continue;
    }
    const gt = bounded.indexOf('>', lt + 1);
    if (gt < 0) break;

    const rawTag = lower.slice(lt + 1, gt).trim();
    const closing = rawTag.startsWith('/');
    const tagName = (closing ? rawTag.slice(1) : rawTag).split(/[\s/]/)[0];

    if (!closing && (tagName === 'script' || tagName === 'style')) {
      const closeTag = `</${tagName}`;
      const closeStart = lower.indexOf(closeTag, gt + 1);
      if (closeStart < 0) break;
      const closeGt = bounded.indexOf('>', closeStart + closeTag.length);
      pos = closeGt < 0 ? bounded.length : closeGt + 1;
      chunks.push(' ');
      continue;
    }

    if (tagName === 'br' || (closing && BLOCK_END_TAGS.has(tagName))) {
      chunks.push('\n');
    } else if (tagName === 'td' || tagName === 'th' || tagName === 'dt') {
      chunks.push(' ');
    }
    pos = gt + 1;
  }

  return decodeHtmlEntities(chunks.join(''))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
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

/** Reads an attribute value from a single tag attribute slice (case-insensitive name). */
function readAttr(attrs: string, attrName: string): string | undefined {
  const lower = attrs.toLowerCase();
  const target = attrName.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(target, pos);
    if (idx < 0) return undefined;
    const before = idx === 0 ? ' ' : lower[idx - 1];
    const after = lower[idx + target.length] ?? '';
    pos = idx + target.length;
    if (!/\s/.test(before) || (after !== '=' && !/\s/.test(after))) continue;
    const eq = lower.indexOf('=', idx + target.length);
    if (eq < 0 || lower.slice(idx + target.length, eq).trim() !== '') continue;
    const rest = attrs.slice(eq + 1).trimStart();
    if (!rest) return undefined;
    const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : '';
    if (quote) {
      const end = rest.indexOf(quote, 1);
      return end < 0 ? undefined : decodeHtmlEntities(rest.slice(1, end));
    }
    return decodeHtmlEntities(rest.split(/[\s/>]/)[0]);
  }
  return undefined;
}

/** Linear scan of a single tag's paired inner contents (e.g. `<td>...</td>` or `<th>...</th>`). */
function scanCells(rowHtml: string): string[] {
  const lower = rowHtml.toLowerCase();
  const cells: string[] = [];
  let pos = 0;
  while (pos < lower.length && cells.length < 4) {
    const td = lower.indexOf('<td', pos);
    const th = lower.indexOf('<th', pos);
    const start = td < 0 ? th : th < 0 ? td : Math.min(td, th);
    if (start < 0) break;
    const tag = start === td ? 'td' : 'th';
    const nextChar = lower[start + 3];
    if (nextChar && !/[\s/>]/.test(nextChar)) {
      pos = start + 3;
      continue;
    }
    const openEnd = rowHtml.indexOf('>', start + 3);
    if (openEnd < 0) break;
    const closeStart = lower.indexOf(`</${tag}`, openEnd + 1);
    if (closeStart < 0) break;
    const inner = rowHtml.slice(openEnd + 1, Math.min(closeStart, openEnd + 1 + MAX_CELL_HTML));
    cells.push(stripHtmlToText(inner).replace(/\s+/g, ' ').trim());
    const closeEnd = rowHtml.indexOf('>', closeStart + 4);
    pos = closeEnd < 0 ? closeStart + 4 : closeEnd + 1;
  }
  return cells;
}

function addLabelValueFact(
  facts: ExtractedFact[],
  evidence: string[],
  label: string,
  rawValue: string,
): void {
  const mapped = matchFactLabel(label);
  if (!mapped) return;
  const cleaned = cleanFactValue(rawValue);
  if (!cleaned || !plausibleHtmlValue(mapped.name, cleaned)) return;
  if (mapped.name === 'date' || mapped.name === 'arrival date' || mapped.name === 'due date') {
    const iso = splitIsoDateTime(cleaned);
    if (iso) {
      facts.push({ kind: mapped.kind, name: mapped.name, value: iso.date, source: 'html' });
      evidence.push(iso.date);
      if (mapped.kind === 'travel' && iso.time) {
        facts.push({ kind: 'travel', name: 'time', value: iso.time, source: 'html' });
        evidence.push(iso.time);
      }
      return;
    }
  }
  facts.push({ kind: mapped.kind, name: mapped.name, value: cleaned, source: 'html' });
  evidence.push(cleaned);
}

/** Extracts label/value pairs from `<tr>` two-cell rows in linear time. */
function extractTablePairs(html: string, facts: ExtractedFact[], evidence: string[]): void {
  const lower = html.toLowerCase();
  let pos = 0;
  let scanned = 0;
  while (pos < lower.length && scanned < MAX_PAIRS) {
    const start = lower.indexOf('<tr', pos);
    if (start < 0) break;
    const nextChar = lower[start + 3];
    if (nextChar && !/[\s/>]/.test(nextChar)) {
      pos = start + 3;
      continue;
    }
    const openEnd = html.indexOf('>', start + 3);
    if (openEnd < 0) break;
    const closeStart = lower.indexOf('</tr', openEnd + 1);
    if (closeStart < 0) break;
    const rowHtml = html.slice(openEnd + 1, Math.min(closeStart, openEnd + 1 + MAX_CELL_HTML * 2));
    const cells = scanCells(rowHtml);
    if (cells.length === 2 && cells[0] && cells[1]) {
      scanned += 1;
      addLabelValueFact(facts, evidence, cells[0], cells[1]);
    }
    const closeEnd = html.indexOf('>', closeStart + 4);
    pos = closeEnd < 0 ? closeStart + 4 : closeEnd + 1;
  }
}

/** Extracts label/value pairs from `<dt>...</dt><dd>...</dd>` definition lists in linear time. */
function extractDefinitionPairs(html: string, facts: ExtractedFact[], evidence: string[]): void {
  const lower = html.toLowerCase();
  let pos = 0;
  let scanned = 0;
  while (pos < lower.length && scanned < MAX_PAIRS) {
    const dtStart = lower.indexOf('<dt', pos);
    if (dtStart < 0) break;
    const dtOpenEnd = html.indexOf('>', dtStart + 3);
    if (dtOpenEnd < 0) break;
    const dtClose = lower.indexOf('</dt', dtOpenEnd + 1);
    if (dtClose < 0) break;
    const ddStart = lower.indexOf('<dd', dtClose + 4);
    if (ddStart < 0 || ddStart - dtClose > 64) {
      pos = dtClose + 4;
      continue;
    }
    const ddOpenEnd = html.indexOf('>', ddStart + 3);
    if (ddOpenEnd < 0) break;
    const ddClose = lower.indexOf('</dd', ddOpenEnd + 1);
    if (ddClose < 0) break;
    const label = stripHtmlToText(html.slice(dtOpenEnd + 1, Math.min(dtClose, dtOpenEnd + 256)));
    const value = stripHtmlToText(html.slice(ddOpenEnd + 1, Math.min(ddClose, ddOpenEnd + 512)));
    if (label && value) {
      scanned += 1;
      addLabelValueFact(facts, evidence, label, value);
    }
    pos = ddClose + 4;
  }
}

/** Extracts known schema.org microdata `itemprop="..."` values from tags in linear time. */
function extractMicrodata(html: string, facts: ExtractedFact[], evidence: string[]): void {
  const lower = html.toLowerCase();
  let pos = 0;
  let scanned = 0;
  while (pos < lower.length && scanned < MAX_PAIRS) {
    const idx = lower.indexOf('itemprop', pos);
    if (idx < 0) break;
    const lt = html.lastIndexOf('<', idx);
    const gt = html.indexOf('>', idx);
    if (lt < 0 || gt < 0 || gt - lt > 512) {
      pos = idx + 8;
      continue;
    }
    const tagBody = html.slice(lt + 1, gt);
    const tagName = tagBody.trimStart().split(/[\s/]/)[0].toLowerCase();
    const prop = readAttr(tagBody, 'itemprop')?.toLowerCase();
    const mapped = prop ? ITEMPROP_MAP[prop] : undefined;
    if (mapped) {
      scanned += 1;
      let raw = readAttr(tagBody, 'content');
      if (!raw && tagName !== 'meta' && tagName !== 'link') {
        const close = lower.indexOf(`</${tagName}`, gt + 1);
        if (close > gt && close - gt <= 512) {
          raw = stripHtmlToText(html.slice(gt + 1, close));
        }
      }
      if (raw) {
        const cleaned = cleanFactValue(raw);
        if (cleaned && plausibleHtmlValue(mapped.name, cleaned)) {
          const iso =
            mapped.name === 'date' || mapped.name === 'arrival date' || mapped.name === 'due date'
              ? splitIsoDateTime(cleaned)
              : undefined;
          if (iso) {
            facts.push({ kind: mapped.kind, name: mapped.name, value: iso.date, source: 'html' });
            evidence.push(iso.date);
            if (mapped.kind === 'travel' && iso.time) {
              facts.push({ kind: 'travel', name: 'time', value: iso.time, source: 'html' });
              evidence.push(iso.time);
            }
          } else {
            facts.push({ kind: mapped.kind, name: mapped.name, value: cleaned, source: 'html' });
            evidence.push(cleaned);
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
  evidence: string[];
  visibleText: string;
} {
  if (!html) return { facts: [], evidence: [], visibleText: '' };
  const bounded = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  const facts: ExtractedFact[] = [];
  const evidence: string[] = [];
  extractTablePairs(bounded, facts, evidence);
  extractDefinitionPairs(bounded, facts, evidence);
  extractMicrodata(bounded, facts, evidence);
  const visibleText = stripHtmlToText(bounded);
  return { facts, evidence, visibleText };
}
