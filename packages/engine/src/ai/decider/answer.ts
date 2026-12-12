import type { Job } from '../jobs';
import {
  cleanRecordActionLabel,
  type RecordActionKind,
  type RecordFact,
  type TopicMatch,
} from '../record';

/** Model-proposed primary action before verifying link indices and attachment availability. */
export interface ModelAction {
  kind: RecordActionKind;
  label: string;
  link?: number;
}

/** One conversation's answer from a model, after shape checks; exactness is checked when the record is built. */
export interface ModelAnswer {
  job: Job;
  confidence: number;
  sure: boolean;
  kind: string | null;
  why: string | null;
  short: string | null;
  facts: Record<string, string>;
  /** Fact names the model explicitly set to null or empty string (never backstopped). */
  omittedFacts?: ReadonlySet<string>;
  topics: TopicMatch[];
  action?: ModelAction | null;
}

const JOBS = new Set<string>(['ask', 'update', 'read', 'newPerson', 'record', 'other']);
const ACTION_KINDS = new Set<string>(['reply', 'nudge', 'done', 'link', 'attachment', 'calendar']);
const WHY_LIMIT = 300;
const SHORT_LIMIT = 400;
const KIND_LIMIT = 80;

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function text(value: unknown, limit: number) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= limit ? trimmed : null;
}

function factsOf(value: unknown): { facts: Record<string, string>; omittedFacts?: Set<string> } {
  const facts: Record<string, string> = {};
  let omitted: Set<string> | undefined;
  if (!isObject(value)) return { facts };
  for (const [name, fact] of Object.entries(value)) {
    if (typeof fact === 'string' && fact.trim()) {
      facts[name] = fact;
    } else if (fact === null || (typeof fact === 'string' && !fact.trim())) {
      omitted ??= new Set();
      omitted.add(name);
    }
  }
  return omitted ? { facts, omittedFacts: omitted } : { facts };
}

function topicsOf(value: unknown): TopicMatch[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isObject)
    .filter(t => typeof t.topic === 'string')
    .map(t => ({ topic: String(t.topic), sure: t.sure === true }));
}

function actionOf(value: unknown): ModelAction | null {
  if (!isObject(value)) return null;
  if (typeof value.kind !== 'string' || !ACTION_KINDS.has(value.kind)) return null;
  const label = cleanRecordActionLabel(value.label);
  if (!label) return null;
  const kind = value.kind as RecordActionKind;
  if (kind === 'link') {
    const link = typeof value.link === 'number' && Number.isInteger(value.link) ? value.link : 0;
    return link >= 1 ? { kind, label, link } : null;
  }
  return { kind, label };
}

function answerOf(raw: Loose): ModelAnswer | undefined {
  if (typeof raw.job !== 'string' || !JOBS.has(raw.job)) return undefined;
  const confidence = typeof raw.confidence === 'number' ? raw.confidence : 0;
  const { facts, omittedFacts } = factsOf(raw.facts);
  const action = actionOf(raw.action);
  return {
    job: raw.job as Job,
    confidence: Math.min(1, Math.max(0, Number.isFinite(confidence) ? confidence : 0)),
    sure: raw.sure === true,
    kind: text(raw.kind, KIND_LIMIT),
    why: text(raw.why, WHY_LIMIT),
    short: text(raw.short, SHORT_LIMIT),
    facts,
    ...(omittedFacts ? { omittedFacts } : {}),
    topics: topicsOf(raw.topics),
    ...(action ? { action } : {}),
  };
}

/** The answers in a model's reply, by email id; anything malformed is left out (and so treated as unsure). */
export function parseAnswers(content: string): Map<string, ModelAnswer> {
  const answers = new Map<string, ModelAnswer>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
  } catch {
    return answers;
  }
  const results = isObject(parsed) && Array.isArray(parsed.results) ? parsed.results : [];
  for (const raw of results.filter(isObject)) {
    const answer = answerOf(raw);
    if (answer && !answers.has(String(raw.id))) answers.set(String(raw.id), answer);
  }
  return answers;
}

/** Every number or code in the short version appears in the text as written (Part 1 item 6). */
export function numbersCopied(short: string, source: string) {
  const tokens = short.match(/[\w$€£#.,:/-]*\d[\w$€£#.,:/-]*/g) ?? [];
  return tokens
    .map(token => token.replace(/^[.,:/-]+|[.,:/-]+$/g, ''))
    .every(token => wholeToken(token).test(source));
}

const escape = (token: string) => token.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
/** A code part such as `PP-48213` of `PP-48213-77` is not the code: no word character, or joiner then one, may touch it. */
const wholeToken = (token: string) =>
  new RegExp(`(?<![\\w]|[\\w][$€£#.,:/-])${escape(token)}(?![\\w]|[$€£#.,:/-][\\w])`);

/**
 * The named facts the model copied exactly from the text, each as a whole (a tracking code cut short is not the code);
 * a missing, changed or cut one is left out. When the model omits a fact (without explicitly nulling it), an optional
 * visible HTML backstop matching the email kind may supply it, still verified verbatim against visible `source`.
 */
export function copiedFacts(
  named: readonly string[],
  answer: Pick<ModelAnswer, 'facts' | 'omittedFacts'>,
  source: string,
  backstop?: ReadonlyMap<string, string>,
): RecordFact[] {
  return named.flatMap(name => {
    const hasModel = Object.hasOwn(answer.facts, name);
    const explicitlyOmitted = answer.omittedFacts?.has(name) ?? false;
    const given = hasModel
      ? answer.facts[name]
      : !explicitlyOmitted
        ? backstop?.get(name)
        : undefined;
    const value = typeof given === 'string' ? given.trim() : '';
    return value && wholeToken(value).test(source) ? [{ name, value }] : [];
  });
}

/** Only the topics asked about, each once. */
export function askedTopics(answer: Pick<ModelAnswer, 'topics'>, asked: readonly string[]) {
  const seen = new Set<string>();
  return answer.topics.filter(t => {
    if (!asked.includes(t.topic) || seen.has(t.topic)) return false;
    seen.add(t.topic);
    return true;
  });
}
