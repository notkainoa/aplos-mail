import type { ModelRef } from '@aplos/contract';
import type { LaneInput } from '../../ports/content';
import { jobFor, type Job } from '../jobs';
import { providerRow, trainsOnInputs } from '../providers';
import { factsRecord, type RecordWrite } from '../record';
import { parseAnswers, type ModelAnswer } from './answer';
import { capOpen, spend, turnTokens } from './budget';
import { DEFAULT_SHAPE, earlierNewText, modelRecord } from './build';
import { readConfidenceLine } from './confidence-line';
import { kindPlan } from './kind';
import { DECIDER_SYSTEM, deciderPrompt, type PromptEmail } from './prompts';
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
  batchSize: 10,
  sureAt: readConfidenceLine(),
};

/** Tokens a model may answer with, per conversation in the batch. */
const ANSWER_TOKENS = 600;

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

/** A hidden job the plain facts are sure of, with no topics to check, needs no model call; visible mail still runs for summaries, actions and false-positive checks. */
function factsSuffice(item: DeciderItem, pinned: Job | undefined) {
  if (!pinned || item.topics?.length) return false;
  const shape = item.treatment?.shape ?? DEFAULT_SHAPE[pinned];
  return shape === 'hidden';
}

/** The job the plain facts are sure of from the newest email's whole text; the queue asks for its facts with it. */
export function sureJobOf(input: LaneInput, text: string, selfSent = false) {
  if (selfSent) return undefined;
  try {
    const result = jobFor({ ...input, text });
    // Never pin `newPerson` from headers alone: automated SaaS welcomes often look clean and must be judged by the model.
    if (result.confidence !== 'sure' || result.job === 'newPerson') return undefined;
    return result.job;
  } catch {
    return undefined;
  }
}

function promptEmail(p: Pending, id: string): PromptEmail {
  return {
    id,
    input: p.item.input,
    newest: p.item.newest.text,
    earlier: earlierNewText(p.item),
    job: p.pinned,
    facts: p.item.treatment?.shape === 'brief' ? (p.item.treatment.facts ?? []) : [],
    topics: (p.item.topics ?? []).map(t => t.topic),
    extracted: p.extracted.facts,
    links: p.extracted.links,
    hasAttachments: p.item.hasAttachments,
    selfSent: p.item.selfSent,
  };
}

/** One batched request; undefined when the cap is spent or the call fails. */
async function ask(model: ModelRef, batch: Pending[], config: DeciderConfig, deps: DeciderDeps) {
  if (!deps.transport || !capOpen(config.dailyCap, deps.usage, deps.now())) return undefined;
  const kinds = [...new Set(batch.flatMap(p => p.item.kinds ?? []))];
  const prompt = deciderPrompt(
    batch.map((p, i) => promptEmail(p, String(i + 1))),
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
    return parseAnswers(turn.content);
  } catch {
    return undefined;
  }
}

const isSure = (answer: ModelAnswer, config: DeciderConfig) =>
  answer.sure && answer.confidence >= config.sureAt;

function chunks<T>(list: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += Math.max(1, size)) out.push(list.slice(i, i + size));
  return out;
}

async function firstPass(
  pending: Pending[],
  results: Results,
  config: DeciderConfig,
  deps: DeciderDeps,
) {
  const escalate: Pending[] = [];
  for (const batch of chunks(pending, config.batchSize)) {
    const answers = await ask(config.decisions, batch, config, deps);
    batch.forEach((p, i) => {
      const answer = answers?.get(String(i + 1));
      if (!answers) results[p.index] = facts(p.item);
      else if (answer && (p.pinned || isSure(answer, config)))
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
  for (const batch of chunks(escalate, config.batchSize)) {
    const answers = thinkingOn ? await ask(config.thinking, batch, config, deps) : undefined;
    batch.forEach((p, i) => {
      const answer = answers?.get(String(i + 1));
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
