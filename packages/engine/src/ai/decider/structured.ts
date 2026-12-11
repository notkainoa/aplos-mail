import type { DeciderEmail, DeciderItem } from './types';
import {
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

const SOURCE_RANK: Readonly<Record<FactSource, number>> = {
  'json-ld': 4,
  html: 3,
  header: 2,
  text: 1,
};

const EMPTY_RESULT: StructuredExtractResult = { facts: [], extraSource: '' };

/** Deduplicates extracted facts by fact name, keeping the highest-precedence source. */
function mergeFacts(candidates: readonly ExtractedFact[]): ExtractedFact[] {
  const byName = new Map<string, ExtractedFact>();
  for (const fact of candidates) {
    const existing = byName.get(fact.name);
    if (!existing || SOURCE_RANK[fact.source] > SOURCE_RANK[existing.source]) {
      byName.set(fact.name, fact);
    }
  }
  return [...byName.values()];
}

/** Extracts deterministic structured facts from one email's headers, plain text and optional HTML. */
export function extractStructuredFacts(input: StructuredExtractInput): StructuredExtractResult {
  try {
    const candidates: ExtractedFact[] = [];
    const extraParts: string[] = [];

    if (input.html) {
      const jsonLd = extractJsonLdFacts(input.html);
      candidates.push(...jsonLd.facts);
      extraParts.push(...jsonLd.evidence);

      const html = extractHtmlFacts(input.html);
      candidates.push(...html.facts);
      extraParts.push(...html.evidence);
      if (html.visibleText) {
        extraParts.push(html.visibleText);
      }

      const combinedText = input.text?.trim() ? input.text : html.visibleText;
      candidates.push(
        ...extractTextAndHeaderFacts({
          subject: input.subject,
          fromName: input.fromName,
          text: combinedText,
        }),
      );
      if (input.text?.trim() && html.visibleText && html.visibleText !== input.text.trim()) {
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
      facts: mergeFacts(candidates),
      extraSource: extraParts.filter(Boolean).join('\n'),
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

/** Extracts deterministic structured facts only from unseen emails of a conversation (newest first). */
export function extractItemFacts(item: DeciderItem): StructuredExtractResult {
  try {
    const unseen = unseenEmails(item);
    const candidates: ExtractedFact[] = [];
    const extraParts: string[] = [];
    const { message } = item.input;

    // Walk newest-first so newer unseen emails win ties over older unseen emails.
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
      candidates.push(...extracted.facts);
      if (extracted.extraSource) extraParts.push(extracted.extraSource);
    }

    return {
      facts: mergeFacts(candidates),
      extraSource: extraParts.join('\n'),
    };
  } catch {
    return EMPTY_RESULT;
  }
}

/** Authoritative structured-markup facts (JSON-LD and HTML markup) used to backstop omitted model facts. */
export function backstopFacts(extracted: StructuredExtractResult): Record<string, string> {
  const out: Record<string, string> = {};
  for (const fact of extracted.facts) {
    if (fact.source === 'json-ld' || fact.source === 'html') {
      out[fact.name] = fact.value;
    }
  }
  return out;
}

/** Verbatim verification source for exact-fact and number checks: unseen text, headers and unseen HTML/JSON-LD content. */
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
