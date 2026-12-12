import type { DeciderEmail, DeciderItem } from './types';
import {
  asciiLower,
  type ExtractedFact,
  type ExtractedKind,
  type FactSource,
  type StructuredExtractInput,
  type StructuredExtractResult,
} from './structured-guard';
import { extractHtmlFacts } from './structured-html';
import { extractJsonLdFacts } from './structured-jsonld';
import { extractTextAndHeaderFacts } from './structured-text';

export type {
  ExtractedFact,
  ExtractedKind,
  FactSource,
  StructuredExtractInput,
  StructuredExtractResult,
};

/**
 * Deterministic structured-fact pre-extractor (zero external dependencies, bounded, ReDoS-safe).
 * Extracts verbatim facts for shipping, travel, bills and sign-in codes from JSON-LD, HTML markup,
 * headers and plain text before calling the AI model. Never throws.
 */

const SOURCE_RANK = new Map<FactSource, number>([
  ['json-ld', 4],
  ['html', 3],
  ['header', 2],
  ['text', 1],
]);

const EXTRACTED_KINDS = new Set<string>(['shipping', 'travel', 'bills', 'sign-in codes']);

const EMPTY_RESULT: StructuredExtractResult = { facts: [], backstop: [], extraSource: '' };

const factKey = (fact: Pick<ExtractedFact, 'kind' | 'name'>) => `${fact.kind}\0${fact.name}`;

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Deduplicates facts within a single email by `(kind, name)`, keeping the highest-precedence source. */
function mergeFactsWithinEmail(candidates: readonly ExtractedFact[]): ExtractedFact[] {
  const byKey = new Map<string, ExtractedFact>();
  for (const fact of candidates) {
    const key = factKey(fact);
    const existing = byKey.get(key);
    const nextRank = SOURCE_RANK.get(fact.source) ?? 0;
    const prevRank = existing ? (SOURCE_RANK.get(existing.source) ?? 0) : -1;
    if (!existing || nextRank > prevRank) {
      byKey.set(key, fact);
    }
  }
  return [...byKey.values()];
}

/** Deduplicates visible HTML backstop facts within a single email by `(kind, name)`. */
function dedupeBackstop(candidates: readonly ExtractedFact[]): ExtractedFact[] {
  const byKey = new Map<string, ExtractedFact>();
  for (const fact of candidates) {
    const key = factKey(fact);
    if (!byKey.has(key)) byKey.set(key, fact);
  }
  return [...byKey.values()];
}

/** Extracts deterministic structured facts from one email's headers, plain text and optional HTML. */
export function extractStructuredFacts(input: StructuredExtractInput): StructuredExtractResult {
  try {
    const candidates: ExtractedFact[] = [];
    const backstopCandidates: ExtractedFact[] = [];
    let extraSource = '';

    if (input.html) {
      const jsonLd = extractJsonLdFacts(input.html);
      candidates.push(...jsonLd.facts);

      const html = extractHtmlFacts(input.html);
      candidates.push(...html.facts);
      backstopCandidates.push(...html.visibleFacts);
      extraSource = html.visibleText;

      const trimmedText = input.text?.trim() ?? '';
      const combinedText = trimmedText ? input.text : html.visibleText;
      candidates.push(
        ...extractTextAndHeaderFacts({
          subject: input.subject,
          fromName: input.fromName,
          text: combinedText,
        }),
      );
      if (
        trimmedText &&
        html.visibleText &&
        normalizeWhitespace(html.visibleText) !== normalizeWhitespace(trimmedText)
      ) {
        candidates.push(...extractTextAndHeaderFacts({ text: html.visibleText }));
      }
    } else {
      candidates.push(
        ...extractTextAndHeaderFacts({
          subject: input.subject,
          fromName: input.fromName,
          text: input.text,
        }),
      );
    }

    return {
      facts: mergeFactsWithinEmail(candidates),
      backstop: dedupeBackstop(backstopCandidates),
      extraSource,
    };
  } catch {
    return EMPTY_RESULT;
  }
}

/** The emails after `seenUpTo`, oldest first; at least the newest. */
export function unseenEmails(item: DeciderItem): DeciderEmail[] {
  const emails = [...(item.earlier ?? []), item.newest];
  const seen = item.seenUpTo ? emails.findIndex(e => e.remoteId === item.seenUpTo) : -1;
  const after = emails.slice(seen + 1);
  return after.length ? after : [item.newest];
}

/**
 * Extracts deterministic structured facts only from unseen emails of a conversation.
 * Ranks sources within each email first, then merges unseen emails newest-first so older emails
 * only fill facts absent from newer emails.
 */
export function extractItemFacts(item: DeciderItem): StructuredExtractResult {
  try {
    const unseen = unseenEmails(item);
    const seenKeys = new Set<string>();
    const mergedFacts: ExtractedFact[] = [];
    const mergedBackstop: ExtractedFact[] = [];
    const extraParts: string[] = [];
    const { message } = item.input;

    for (let i = unseen.length - 1; i >= 0; i -= 1) {
      const email = unseen[i];
      const isNewest = email.remoteId === item.newest.remoteId;
      const extracted = extractStructuredFacts({
        subject: isNewest ? message.subject : undefined,
        fromName: isNewest ? message.from?.name : undefined,
        fromAddress: isNewest ? message.from?.address : undefined,
        text: email.text,
        html: email.html,
      });

      const emailKeys = new Set<string>();
      for (const fact of extracted.facts) {
        const key = factKey(fact);
        if (!seenKeys.has(key)) {
          mergedFacts.push(fact);
          emailKeys.add(key);
        }
      }
      for (const fact of extracted.backstop) {
        const key = factKey(fact);
        if (!seenKeys.has(key)) {
          mergedBackstop.push(fact);
          emailKeys.add(key);
        }
      }
      for (const key of emailKeys) seenKeys.add(key);
      if (extracted.extraSource) extraParts.push(extracted.extraSource);
    }

    return {
      facts: mergedFacts,
      backstop: mergedBackstop,
      extraSource: extraParts.join('\n'),
    };
  } catch {
    return EMPTY_RESULT;
  }
}

/**
 * Visible HTML structured-markup facts scoped strictly to `mailKind` for backstopping omitted facts.
 * Never includes invisible JSON-LD, `<meta>`, commented HTML or hidden elements.
 */
export function backstopFacts(
  extracted: StructuredExtractResult,
  mailKind: string | null | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  const kind = mailKind ? asciiLower(mailKind.trim()) : '';
  if (!kind || !EXTRACTED_KINDS.has(kind)) return out;
  for (const fact of extracted.backstop) {
    if (fact.kind === kind && !out.has(fact.name)) {
      out.set(fact.name, fact.value);
    }
  }
  return out;
}

/**
 * Verbatim verification source for exact-fact and number checks: visible unseen text, headers
 * and visible stripped HTML text only (never raw JSON-LD, `<meta>` or hidden elements).
 */
export function verificationSource(
  item: DeciderItem,
  bodyText: string,
  extracted: StructuredExtractResult,
): string {
  const parts = [bodyText];
  if (item.input.message.subject) parts.push(item.input.message.subject);
  if (item.input.message.from?.name) parts.push(item.input.message.from.name);
  if (extracted.extraSource) parts.push(extracted.extraSource);
  return parts.join('\n');
}
