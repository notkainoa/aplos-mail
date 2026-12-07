import { readFileSync } from 'node:fs';
import type { AiChatRequest, AiChatTurn } from '../../src/ports/ai';
import type { RecordWrite } from '../../src/ai/record';
import { localDay } from '../../src/ai/providers';
import {
  decideMany,
  DEFAULT_DECIDER_CONFIG,
  memoryUsage,
  type DeciderItem,
} from '../../src/ai/decider';
import { JOBS, loadJobCases, type Job, type JobCase } from './jobs-corpus';
import { EVAL_TOPICS, TOPIC_CASES, topicInput, type TopicCase } from './decider-topics';

/*
 * Runs the decider on Job 2's corpus (980 made-up cases) against Groq and prints misplacement against baseline.json.
 * Not a test and never run in CI: it needs a real key and the network.
 *   GROQ_API_KEY=... node scripts/audit/electron-node.mjs --import tsx packages/engine/tests/ai/decider-eval.ts
 * Optional: DECIDER_EVAL_LIMIT=<n> runs the first n cases of each job; DECIDER_EVAL_BATCH=<n> sets the batch size
 * (smaller batches fit a free key's tokens-per-minute limit). A failed call falls back to the plain facts, so the
 * "failed calls" line must be 0 for the numbers to measure the models. Topic placement runs on the made-up cases in
 * decider-topics.ts: each email is asked about every topic, and a case is misplaced when the matches differ.
 */

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

interface Score {
  correct: number;
  total: number;
}

type Baseline = { full: Record<Job | 'overall', Score> };

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

function groqBody(req: AiChatRequest) {
  return JSON.stringify({
    model: req.model.model,
    messages: req.messages.map(m => ({ role: m.role, content: m.content ?? '' })),
    max_completion_tokens: req.maxTokens,
    response_format: req.json ? { type: 'json_object' } : undefined,
  });
}

async function groqOnce(req: AiChatRequest, key: string) {
  return fetch(GROQ_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: groqBody(req),
  });
}

/** Retries rate limits and server errors; the decider itself treats any throw as "use the plain facts". */
async function groqChat(req: AiChatRequest, key: string): Promise<AiChatTurn> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await groqOnce(req, key);
    if (response.ok) {
      const body = (await response.json()) as {
        choices: { message: { content: string | null }; finish_reason?: string }[];
        usage?: { prompt_tokens: number; completion_tokens: number };
      };
      const choice = body.choices[0];
      return {
        content: choice?.message.content ?? '',
        toolCalls: [],
        finishReason: choice?.finish_reason,
        usage: body.usage && {
          prompt: body.usage.prompt_tokens,
          completion: body.usage.completion_tokens,
        },
      };
    }
    if (response.status !== 429 && response.status < 500) {
      throw new Error(`groq ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    const wait = Number(response.headers.get('retry-after') ?? '0');
    if (wait > 120) throw new Error(`groq ${response.status}: retry after ${wait}s (daily limit?)`);
    console.error(`groq ${response.status}: waiting ${Math.max(wait, 2 * (attempt + 1))}s`);
    await sleep(Math.max(wait * 1000, 2000 * (attempt + 1)));
  }
  throw new Error('groq: still rate limited');
}

function item(c: JobCase): DeciderItem {
  return {
    accountId: 'eval',
    remoteThreadId: c.id,
    newest: { remoteId: c.id, text: c.input.text },
    input: c.input,
  };
}

/** Visible mail placed hidden: a case whose job is not `other` that lands in Everything else. */
const wronglyHidden = (c: JobCase, w: RecordWrite | undefined) =>
  c.job !== 'other' && (w?.section ?? 'everythingElse') === 'everythingElse';

const percent = (n: number, total: number) =>
  total ? `${((100 * n) / total).toFixed(1)}%` : 'n/a';

function line(label: string, wrong: number, total: number, base: Score) {
  const baseWrong = base.total - base.correct;
  return `${label.padEnd(9)} | ${`${wrong}/${total} (${percent(wrong, total)})`.padEnd(18)} | ${baseWrong}/${base.total} (${percent(baseWrong, base.total)})`;
}

function report(cases: JobCase[], writes: (RecordWrite | undefined)[], baseline: Baseline) {
  const rows = cases.map((c, i) => ({ c, w: writes[i] }));
  const wrong = (group: typeof rows) => group.filter(r => r.w?.job !== r.c.job).length;
  console.log('Job       | decider misplaced  | baseline misplaced');
  for (const job of JOBS) {
    const group = rows.filter(r => r.c.job === job);
    console.log(line(job, wrong(group), group.length, baseline.full[job]));
  }
  console.log(line('overall', wrong(rows), rows.length, baseline.full.overall));
  const hidden = rows.filter(r => wronglyHidden(r.c, r.w)).length;
  console.log(`Wrongly hidden: ${hidden}/${rows.length} (${percent(hidden, rows.length)})`);
  const by = new Map<string, number>();
  for (const r of rows)
    by.set(r.w?.decidedBy ?? 'none', (by.get(r.w?.decidedBy ?? 'none') ?? 0) + 1);
  console.log(`Decided by: ${[...by].map(([k, n]) => `${k} ${n}`).join(', ')}`);
}

function topicItem(c: TopicCase): DeciderItem {
  const input = topicInput(c);
  return {
    accountId: 'eval',
    remoteThreadId: c.id,
    newest: { remoteId: c.id, text: c.text },
    input,
    topics: EVAL_TOPICS.map((topic, i) => ({ name: `topic${i}`, topic })),
  };
}

/** Missed: a topic the email is about that did not match. Wrong: a match for a topic it is not about. */
function topicReport(writes: (RecordWrite | undefined)[]) {
  let missed = 0;
  let wrong = 0;
  let misplaced = 0;
  TOPIC_CASES.forEach((c, i) => {
    const got = new Set((writes[i]?.topics ?? []).map(t => t.topic));
    const miss = c.about.filter(t => !got.has(t)).length;
    const extra = [...got].filter(t => !c.about.includes(t)).length;
    missed += miss;
    wrong += extra;
    if (miss + extra > 0) misplaced += 1;
  });
  const n = TOPIC_CASES.length;
  console.log(`Topic placement: misplaced ${misplaced}/${n} (${percent(misplaced, n)})`);
  console.log(`Topics missed: ${missed}, matched wrongly: ${wrong}`);
}

function selectCases() {
  const all = loadJobCases();
  const limit = Number(process.env.DECIDER_EVAL_LIMIT ?? '0');
  if (!limit) return all;
  return JOBS.flatMap(job => all.filter(c => c.job === job).slice(0, limit));
}

async function main() {
  const key = process.env.GROQ_API_KEY;
  if (!key) {
    console.log('GROQ_API_KEY is not set; nothing run.');
    return;
  }
  const baseline = JSON.parse(
    readFileSync(new URL('./jobs-corpus/baseline.json', import.meta.url), 'utf8'),
  ) as Baseline;
  const cases = selectCases();
  const usage = memoryUsage();
  let calls = 0;
  let failed = 0;
  const chat = async (req: AiChatRequest) => {
    calls += 1;
    console.error(`call ${calls}: ${req.model.model}`);
    try {
      return await groqChat(req, key);
    } catch (error) {
      failed += 1;
      console.error(`call ${calls} failed: ${String(error).slice(0, 300)}`);
      throw error;
    }
  };
  const transport = { chat, keySource: () => 'env' as const };
  const batchSize = Number(process.env.DECIDER_EVAL_BATCH ?? DEFAULT_DECIDER_CONFIG.batchSize);
  const config = {
    ...DEFAULT_DECIDER_CONFIG,
    batchSize,
    dailyCap: { enabled: false, tokens: 0 },
  };
  const started = Date.now();
  const writes = await decideMany(cases.map(item), config, { transport, usage, now: Date.now });
  report(cases, writes, baseline);
  topicReport(
    await decideMany(TOPIC_CASES.map(topicItem), config, { transport, usage, now: Date.now }),
  );
  const tokens = usage.spent(localDay(Date.now()));
  console.log(`Calls: ${calls}, failed calls: ${failed}.`);
  console.log(`Tokens: ${tokens}. Time: ${Math.round((Date.now() - started) / 1000)}s.`);
}

await main();
