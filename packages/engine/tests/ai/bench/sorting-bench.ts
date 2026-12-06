import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { ModelRef } from '@aplos/contract';
import type { AiChatRequest, AiChatTurn } from '../../../src/ports/ai';
import { factsRecord, JOB_SECTION, type RecordWrite } from '../../../src/ai/record';
import {
  decideMany,
  DECIDER_SYSTEM,
  DEFAULT_DECIDER_CONFIG,
  deciderPrompt,
  memoryUsage,
  type DeciderConfig,
  type DeciderItem,
} from '../../../src/ai/decider';
import { parseAnswers } from '../../../src/ai/decider/answer';
import { modelRecord } from '../../../src/ai/decider/build';
import type { Job, JobCase } from '../jobs-corpus';

/*
 * Races sorting methods on 50 hand-graded emails (bench/README.md). Not a test and never run in CI: it needs a real
 * Groq key and the network.
 *   GROQ_API_KEY=... node scripts/audit/electron-node.mjs --import tsx packages/engine/tests/ai/bench/sorting-bench.ts
 * BENCH_METHODS=rules,pipeline-20b-120b,... picks methods (default: all eleven). BENCH_BATCH sets emails per request (default
 * 4, which fits a free key's 8,000 tokens a minute). BENCH_OUT=<dir> writes each method's per-email records as JSON.
 * A "failed calls" count above 0 means that method fell back to the plain facts somewhere and is not a clean measurement.
 */

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const SURE_AT = DEFAULT_DECIDER_CONFIG.sureAt;
const ANSWER_TOKENS = 600;

/** A Groq model, optionally with a reasoning effort after `#` (`openai/gpt-oss-20b#low`). */
const groq = (model: string): ModelRef => ({ provider: 'groq', model });
/** A model the transport has no key for, so the decider never escalates to it. */
const NONE: ModelRef = { provider: 'openai', model: 'none' };

const M20 = groq('openai/gpt-oss-20b');
const M20_LOW = groq('openai/gpt-oss-20b#low');
const M120 = groq('openai/gpt-oss-120b');
const M120_LOW = groq('openai/gpt-oss-120b#low');
const QWEN = groq('qwen/qwen3.8-27b#none');

export interface BenchCase extends JobCase {
  source: string;
  alsoOk: Job[];
}

type Method =
  | { name: string; kind: 'rules' }
  | { name: string; kind: 'pipeline'; decisions: ModelRef; thinking: ModelRef }
  | { name: string; kind: 'model'; model: ModelRef };

const METHODS: Method[] = [
  { name: 'rules', kind: 'rules' },
  { name: 'pipeline-20b-120b', kind: 'pipeline', decisions: M20, thinking: M120 },
  { name: 'pipeline-20blow-120blow', kind: 'pipeline', decisions: M20_LOW, thinking: M120_LOW },
  { name: 'pipeline-20blow-120b', kind: 'pipeline', decisions: M20_LOW, thinking: M120 },
  { name: 'pipeline-qwen-120b', kind: 'pipeline', decisions: QWEN, thinking: M120 },
  { name: 'pipeline-20b', kind: 'pipeline', decisions: M20, thinking: NONE },
  { name: 'pipeline-qwen', kind: 'pipeline', decisions: QWEN, thinking: NONE },
  { name: 'pipeline-120b', kind: 'pipeline', decisions: M120, thinking: NONE },
  { name: 'model-20b', kind: 'model', model: M20 },
  { name: 'model-qwen', kind: 'model', model: QWEN },
  { name: 'model-120b', kind: 'model', model: M120 },
];

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

function groqBody(req: AiChatRequest, jsonMode: boolean) {
  const [model, effort] = req.model.model.split('#');
  return JSON.stringify({
    model,
    messages: req.messages.map(m => ({ role: m.role, content: m.content ?? '' })),
    max_completion_tokens: req.maxTokens,
    response_format: req.json && jsonMode ? { type: 'json_object' } : undefined,
    reasoning_effort: effort,
  });
}

async function turnOf(response: Response): Promise<AiChatTurn> {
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

/**
 * Retries rate limits and server errors; a throw makes the decider use the plain facts (counted as failed). When Groq's
 * JSON mode rejects a reply (`json_validate_failed`), the call is retried once without it, since the answer parser
 * reads JSON out of plain text anyway.
 */
async function groqChat(req: AiChatRequest, key: string): Promise<AiChatTurn> {
  let jsonMode = true;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const response = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: groqBody(req, jsonMode),
    });
    if (response.ok) return turnOf(response);
    const error = response.status === 429 || response.status >= 500 ? '' : await response.text();
    if (jsonMode && error.includes('json_validate_failed')) {
      jsonMode = false;
      continue;
    }
    if (error) throw new Error(`groq ${response.status}: ${error.slice(0, 200)}`);
    const wait = Number(response.headers.get('retry-after') ?? '0');
    if (wait > 120) throw new Error(`groq ${response.status}: retry after ${wait}s (daily limit?)`);
    await sleep(Math.max(wait * 1000, 2000 * (attempt + 1)));
  }
  throw new Error('groq: still rate limited');
}

interface Meter {
  calls: number;
  failed: number;
  tokens: number;
}

function transportFor(key: string, meter: Meter) {
  const chat = async (req: AiChatRequest) => {
    meter.calls += 1;
    try {
      const turn = await groqChat(req, key);
      meter.tokens += (turn.usage?.prompt ?? 0) + (turn.usage?.completion ?? 0);
      return turn;
    } catch (error) {
      meter.failed += 1;
      console.error(`failed call: ${String(error).slice(0, 300)}`);
      throw error;
    }
  };
  const keySource = (provider: string) =>
    provider === 'groq' ? ('env' as const) : ('none' as const);
  return { chat, keySource };
}

function item(c: BenchCase): DeciderItem {
  return {
    accountId: 'bench',
    remoteThreadId: c.id,
    newest: { remoteId: c.id, text: c.input.text },
    input: c.input,
  };
}

function chunks<T>(list: readonly T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** The model alone: no plain facts, no pinned jobs, one pass; unsure answers stay visible like the decider's. */
async function modelOnly(
  cases: BenchCase[],
  model: ModelRef,
  transport: ReturnType<typeof transportFor>,
  batch: number,
) {
  const results: (RecordWrite | undefined)[] = [];
  for (const group of chunks(cases, batch)) {
    const prompt = deciderPrompt(
      group.map((c, i) => ({
        id: String(i + 1),
        input: c.input,
        newest: c.input.text,
        earlier: '',
        facts: [],
        topics: [],
      })),
    );
    const turn = await transport
      .chat({
        model,
        messages: [
          { role: 'system', content: DECIDER_SYSTEM },
          { role: 'user', content: prompt },
        ],
        toolChoice: 'none',
        json: true,
        maxTokens: ANSWER_TOKENS * group.length,
      })
      .catch(() => undefined);
    const answers = turn ? parseAnswers(turn.content) : new Map();
    group.forEach((c, i) => {
      const answer = answers.get(String(i + 1));
      results.push(
        answer && modelRecord(item(c), { answer, model, by: 'decisions', sureAt: SURE_AT }),
      );
    });
  }
  return results;
}

function pipelineConfig(
  method: Extract<Method, { kind: 'pipeline' }>,
  batch: number,
): DeciderConfig {
  return {
    ...DEFAULT_DECIDER_CONFIG,
    decisions: method.decisions,
    thinking: method.thinking,
    batchSize: batch,
    dailyCap: { enabled: false, tokens: 0 },
  };
}

async function run(method: Method, cases: BenchCase[], key: string, batch: number, meter: Meter) {
  if (method.kind === 'rules') return cases.map(c => factsRecord('bench', c.id, c.id, c.input));
  const transport = transportFor(key, meter);
  if (method.kind === 'model') return modelOnly(cases, method.model, transport, batch);
  const deps = { transport, usage: memoryUsage(), now: Date.now };
  return decideMany(cases.map(item), pipelineConfig(method, batch), deps);
}

const HIDDEN_SIDE: readonly Job[] = ['record', 'other'];
/** Jobs whose hiding counts against the 1-in-200 line (RETHINK.md Part 1 item 9). */
const MUST_SHOW: readonly Job[] = ['ask', 'update', 'newPerson'];
const isHidden = (w: RecordWrite | undefined) =>
  w?.treatment === 'hidden' || w?.section === 'everythingElse';

interface Row {
  c: BenchCase;
  w: RecordWrite | undefined;
}

function score(rows: Row[]) {
  const count = (test: (r: Row) => boolean) => rows.filter(test).length;
  const hiddenSide = rows.filter(r => HIDDEN_SIDE.includes(r.c.job));
  return {
    job: count(r => r.w?.job === r.c.job),
    jobOk: count(r => r.w?.job === r.c.job || (!!r.w && r.c.alsoOk.includes(r.w.job))),
    section: count(r => r.w?.section === JOB_SECTION[r.c.job]),
    wronglyHidden: count(r => MUST_SHOW.includes(r.c.job) && isHidden(r.w)),
    hiddenRight: hiddenSide.filter(r => isHidden(r.w)).length,
    hiddenSide: hiddenSide.length,
    unsure: count(r => r.w?.sure === false),
    noAnswer: count(r => !r.w),
  };
}

const pad = (value: string | number, width: number) => String(value).padEnd(width);

function printRow(
  name: string,
  s: ReturnType<typeof score>,
  meter: Meter,
  seconds: number,
  total: number,
) {
  console.log(
    [
      pad(name, 24),
      pad(`${s.job}/${total}`, 7),
      pad(`${s.jobOk}/${total}`, 7),
      pad(`${s.section}/${total}`, 8),
      pad(s.wronglyHidden, 6),
      pad(`${s.hiddenRight}/${s.hiddenSide}`, 7),
      pad(s.unsure, 7),
      pad(`${meter.calls}/${meter.failed}`, 8),
      pad(meter.tokens, 8),
      `${seconds}s`,
    ].join('| '),
  );
}

function decidedBy(rows: Row[]) {
  const by = new Map<string, number>();
  for (const r of rows)
    by.set(r.w?.decidedBy ?? 'none', (by.get(r.w?.decidedBy ?? 'none') ?? 0) + 1);
  return [...by].map(([k, n]) => `${k} ${n}`).join(', ');
}

function save(dir: string | undefined, name: string, rows: Row[]) {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const out = rows.map(({ c, w }) => ({
    id: c.id,
    gold: c.job,
    alsoOk: c.alsoOk,
    record: w ?? null,
  }));
  writeFileSync(`${dir}/${name}.json`, JSON.stringify(out, null, 2));
}

async function main() {
  const key = process.env.GROQ_API_KEY ?? '';
  const cases = JSON.parse(
    readFileSync(new URL('./letterweave-50.json', import.meta.url), 'utf8'),
  ) as BenchCase[];
  const wanted = process.env.BENCH_METHODS?.split(',');
  const batch = Number(process.env.BENCH_BATCH ?? '4');
  console.log(
    'method                | job   | job ok | section | w.hid | hidden | unsure | calls/f | tokens  | time',
  );
  for (const method of METHODS.filter(m => !wanted || wanted.includes(m.name))) {
    if (method.kind !== 'rules' && !key) {
      console.log(`${method.name}: GROQ_API_KEY is not set; skipped.`);
      continue;
    }
    const meter: Meter = { calls: 0, failed: 0, tokens: 0 };
    const started = Date.now();
    const writes = await run(method, cases, key, batch, meter);
    const rows = cases.map((c, i) => ({ c, w: writes[i] }));
    printRow(
      method.name,
      score(rows),
      meter,
      Math.round((Date.now() - started) / 1000),
      cases.length,
    );
    console.error(`${method.name} decided by: ${decidedBy(rows)}`);
    save(process.env.BENCH_OUT, method.name, rows);
  }
}

await main();
