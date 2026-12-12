import type { ModelRef } from '@aplos/contract';
import type { LaneInput } from '../../ports/content';
import { AiCallError } from '../host';
import { jobFor, type Job } from '../jobs';
import { providerRow, trainsOnInputs } from '../providers';
import { factsRecord, type RecordWrite } from '../record';
import { parseAnswers, type ModelAnswer } from './answer';
import { capOpen, spend, turnTokens } from './budget';
import { DEFAULT_SHAPE, earlierNewText, modelRecord } from './build';
import { readConfidenceLine } from './confidence-line';
import { kindPlan } from './kind';
import { DECIDER_SYSTEM, deciderPrompt, emailBlock, type PromptEmail } from './prompts';
import { extractItemFacts, type StructuredExtractResult } from './structured';
import type { DeciderConfig, DeciderDeps, DeciderItem } from './types';

/**
 * The decider (RETHINK.md Part 1 item 10): corrections first, then the plain facts, then the decisions model, then the
 * thinking model for what the first was unsure of. With AI off, no key, a spent daily cap or a failed call, the plain
 * facts decide (`factsRecord`). Background limits (Part 4 item 4): batched requests, a daily cap, tools always off.
 */

export const DEFAULT_DECIDER_CONFIG: DeciderConfig = {
  enabled: true,
  decisions: { provider: 'groq', model: 'openai/gpt-oss-20b' },
  thinking: { provider: 'groq', model: 'openai/gpt-oss-120b' },
  dailyCap: { enabled: true, tokens: 150_000 },
  batchSize: 4,
  sureAt: readConfidenceLine(),
};

/** Tokens a model may answer with, per conversation in the batch. */
const ANSWER_TOKENS = 450;
/** Character ceiling for one user prompt so full-body batches stay comfortably inside free-tier per-request limits. */
const MAX_BATCH_PROMPT_CHARS = 10_000;
/** Compact single-email text budget used when retrying an oversized or rejected single-email call. */
const COMPACT_TEXT_LIMIT = 600;

interface Pending {
  index: number;
  item: DeciderItem;
  extracted: StructuredExtractResult;
  pinned?: Job;
  first?: ModelAnswer;
}

type Results = (RecordWrite | undefined)[];

/** Mail text goes only to a provider with a usable key that does not train on it (ARCH 8.3). */
function usable(model: ModelRef, config: DeciderConfig, deps: DeciderDeps) {
  const row = providerRow(model.provider);
  const paid = config.paid?.includes(model.provider);
  if (!row || !deps.transport || trainsOnInputs(model.provider, paid)) return false;
  return row.keyOptional || deps.transport.keySource(model.provider) !== 'none';
}

const facts = (item: DeciderItem) =>
  factsRecord(item.accountId, item.remoteThreadId, item.newest.remoteId, item.input);

/** A job the plain facts are sure of, with nothing left for a model to shorten or match, needs no call. */
function factsSuffice(item: DeciderItem, pinned: Job | undefined) {
  if (!pinned || item.topics?.length) return false;
  const shape = item.treatment?.shape ?? DEFAULT_SHAPE[pinned];
  return shape === 'full' || shape === 'hidden';
}

/** The job the plain facts are sure of from the newest email's whole text; the queue asks for its facts with it. */
export function sureJobOf(input: LaneInput, text: string, selfSent = false) {
  if (selfSent) return undefined;
  try {
    const result = jobFor({ ...input, text });
    return result.confidence === 'sure' ? result.job : undefined;
  } catch {
    return undefined;
  }
}

function promptEmail(p: Pending, id: string, compact = false): PromptEmail {
  return {
    id,
    input: p.item.input,
    newest: p.item.newest.text,
    earlier: compact ? '' : earlierNewText(p.item),
    ...(compact ? { textLimit: COMPACT_TEXT_LIMIT } : {}),
    job: p.pinned,
    facts: p.item.treatment?.shape === 'brief' ? (p.item.treatment.facts ?? []) : [],
    topics: (p.item.topics ?? []).map(t => t.topic),
    ...(compact ? {} : { extracted: p.extracted.facts, links: p.extracted.links }),
    hasAttachments: p.item.hasAttachments,
    selfSent: p.item.selfSent,
  };
}

interface AskOutcome {
  ok: boolean;
  answers?: Map<string, ModelAnswer>;
  /** True when the provider rejected the request shape/size (`AiCallError('invalid')`), so splitting may recover. */
  invalid?: boolean;
}

interface BatchAnswers {
  answers: Map<string, ModelAnswer>;
  /** 0-based indices inside `batch` whose provider call failed (fall back to facts rather than escalating). */
  failed: Set<number>;
}

/** One provider request; reports whether a failure is an `invalid` (e.g. HTTP 413/400) that batch splitting can recover. */
async function askOnce(
  model: ModelRef,
  batch: Pending[],
  config: DeciderConfig,
  deps: DeciderDeps,
  compact = false,
): Promise<AskOutcome> {
  if (!deps.transport || !capOpen(config.dailyCap, deps.usage, deps.now())) return { ok: false };
  const kinds = [...new Set(batch.flatMap(p => p.item.kinds ?? []))];
  const prompt = deciderPrompt(
    batch.map((p, i) => promptEmail(p, String(i + 1), compact)),
    kinds,
  );
  try {
    const turn = await deps.transport.chat({
      model,
      messages: [
        { role: 'system', content: DECIDER_SYSTEM },
        { role: 'user', content: prompt },
      ],
      toolChoice: 'none',
      json: true,
      maxTokens: ANSWER_TOKENS * batch.length,
    });
    spend(deps.usage, deps.now(), turnTokens(turn, DECIDER_SYSTEM.length + prompt.length));
    return { ok: true, answers: parseAnswers(turn.content) };
  } catch (error) {
    return { ok: false, invalid: error instanceof AiCallError && error.code === 'invalid' };
  }
}

/**
 * Runs one batch, automatically bisecting on `invalid` (e.g. provider 413 request-too-large or 400 JSON failure)
 * so one oversized or unusual email never poisons other emails in the batch.
 */
async function askBatch(
  model: ModelRef,
  batch: Pending[],
  config: DeciderConfig,
  deps: DeciderDeps,
): Promise<BatchAnswers | undefined> {
  const first = await askOnce(model, batch, config, deps);
  if (first.ok && first.answers) return { answers: first.answers, failed: new Set() };
  if (!first.invalid) return undefined;
  if (batch.length === 1) {
    const retry = await askOnce(model, batch, config, deps, true);
    return retry.ok && retry.answers ? { answers: retry.answers, failed: new Set() } : undefined;
  }
  const mid = Math.ceil(batch.length / 2);
  const left = await askBatch(model, batch.slice(0, mid), config, deps);
  const right = await askBatch(model, batch.slice(mid), config, deps);
  if (!left && !right) return undefined;
  const answers = new Map<string, ModelAnswer>();
  const failed = new Set<number>();
  for (let i = 0; i < mid; i += 1) {
    if (!left || left.failed.has(i)) failed.add(i);
    else {
      const a = left.answers.get(String(i + 1));
      if (a) answers.set(String(i + 1), a);
    }
  }
  for (let i = 0; i < batch.length - mid; i += 1) {
    if (!right || right.failed.has(i)) failed.add(mid + i);
    else {
      const a = right.answers.get(String(i + 1));
      if (a) answers.set(String(mid + i + 1), a);
    }
  }
  return { answers, failed };
}

const isSure = (answer: ModelAnswer, config: DeciderConfig) =>
  answer.sure && answer.confidence >= config.sureAt;

/** Groups pending items by both item-count cap (`maxCount`) and total prompt character cap (`MAX_BATCH_PROMPT_CHARS`). */
function packBatches(list: Pending[], maxCount: number): Pending[][] {
  const limit = Math.max(1, maxCount);
  const out: Pending[][] = [];
  let current: Pending[] = [];
  let currentChars = 0;
  for (const item of list) {
    const itemChars = emailBlock(promptEmail(item, '1')).length + 2;
    if (
      current.length > 0 &&
      (current.length >= limit || currentChars + itemChars > MAX_BATCH_PROMPT_CHARS)
    ) {
      out.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += itemChars;
  }
  if (current.length > 0) out.push(current);
  return out;
}

async function firstPass(
  pending: Pending[],
  results: Results,
  config: DeciderConfig,
  deps: DeciderDeps,
) {
  const escalate: Pending[] = [];
  for (const batch of packBatches(pending, config.batchSize)) {
    const outcome = await askBatch(config.decisions, batch, config, deps);
    batch.forEach((p, i) => {
      if (!outcome || outcome.failed.has(i)) {
        results[p.index] = facts(p.item);
        return;
      }
      const answer = outcome.answers.get(String(i + 1));
      if (answer && (p.pinned || isSure(answer, config)))
        results[p.index] = modelRecord(p.item, {
          answer,
          model: config.decisions,
          by: 'decisions',
          pinned: p.pinned,
          sureAt: config.sureAt,
          extracted: p.extracted,
        });
      else escalate.push({ ...p, first: answer });
    });
  }
  return escalate;
}

/** The decisions model's unsure answer stands (shown in full, visible), or the plain facts when it gave none. */
function fallback(p: Pending, config: DeciderConfig) {
  if (!p.first) return facts(p.item);
  return modelRecord(p.item, {
    answer: p.first,
    model: config.decisions,
    by: 'decisions',
    pinned: p.pinned,
    sureAt: config.sureAt,
    extracted: p.extracted,
  });
}

async function secondPass(
  escalate: Pending[],
  results: Results,
  config: DeciderConfig,
  deps: DeciderDeps,
) {
  const thinkingOn = usable(config.thinking, config, deps);
  for (const batch of packBatches(escalate, config.batchSize)) {
    const outcome = thinkingOn ? await askBatch(config.thinking, batch, config, deps) : undefined;
    batch.forEach((p, i) => {
      const answer =
        outcome && !outcome.failed.has(i) ? outcome.answers.get(String(i + 1)) : undefined;
      results[p.index] = answer
        ? modelRecord(p.item, {
            answer,
            model: config.thinking,
            by: 'thinking',
            pinned: p.pinned,
            sureAt: config.sureAt,
            extracted: p.extracted,
          })
        : fallback(p, config);
    });
  }
}

/** Releases raw HTML strings from a decider item once structured facts have been pre-extracted. */
function releaseItemHtml(item: DeciderItem): DeciderItem {
  const hasHtml = Boolean(item.newest.html || item.earlier?.some(e => e.html));
  if (!hasHtml) return item;
  return {
    ...item,
    newest: { remoteId: item.newest.remoteId, text: item.newest.text },
    earlier: item.earlier?.map(e => ({ remoteId: e.remoteId, text: e.text })),
  };
}

/** Decides every conversation; `undefined` means leave the stored record alone (a correction, or no job). */
export async function decideMany(
  items: readonly DeciderItem[],
  config: DeciderConfig,
  deps: DeciderDeps,
): Promise<Results> {
  const results: Results = items.map(() => undefined);
  const aiOn = config.enabled && usable(config.decisions, config, deps);
  const pending: Pending[] = [];
  items.forEach((item, index) => {
    if (item.current?.decidedBy === 'you') return;
    if (!config.enabled) {
      results[index] = facts(item);
      return;
    }
    const kind = kindPlan(item);
    if (kind && 'record' in kind) {
      results[index] = kind.record;
      return;
    }
    const next = kind?.item ?? item;
    const pinned = kind?.pinned ?? sureJobOf(item.input, item.newest.text, item.selfSent);
    if (!aiOn || factsSuffice(next, pinned)) {
      results[index] = facts(item);
      return;
    }
    const extracted = next.extracted ?? extractItemFacts(next);
    pending.push({ index, item: releaseItemHtml(next), extracted, pinned });
  });
  const escalate = await firstPass(pending, results, config, deps);
  await secondPass(escalate, results, config, deps);
  return results;
}

export async function decide(item: DeciderItem, config: DeciderConfig, deps: DeciderDeps) {
  const [write] = await decideMany([item], config, deps);
  return write;
}
