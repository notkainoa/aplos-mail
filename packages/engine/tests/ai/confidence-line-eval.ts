import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { AiChatRequest, AiChatTurn } from '../../src/ports/ai';
import { fromPerson, type RecordWrite } from '../../src/ai/record';
import { localDay } from '../../src/ai/providers';
import {
  CONFIDENCE_LINE_FALLBACK,
  confidenceLineData,
  confidenceLineRow,
  decideMany,
  DEFAULT_DECIDER_CONFIG,
  memoryUsage,
  scoreConfidenceLine,
  sureJobOf,
  type AccuracyScore,
  type ConfidenceLineCandidate,
  type ConfidenceLineFile,
  type ConfidenceLineResult,
  type DeciderItem,
} from '../../src/ai/decider';
import { JOBS, loadJobCases, type Job, type JobCase } from './jobs-corpus';

/*
 * Measures the confidence line on Job 2's 980-case corpus against Groq and, with `--write`, updates
 * src/ai/decider/confidence-line.json. Not a test and never run in CI: it needs a real key and the network.
 *   GROQ_API_KEY=... node scripts/audit/electron-node.mjs --import tsx packages/engine/tests/ai/confidence-line-eval.ts --write
 * The measurement run uses `sureAt: 0`, so a record's `sure` is the model's own sure/unsure and the scorer can sweep
 * every candidate line offline. A failed call falls back to the plain facts; if any call fails the file is not written.
 */

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const DATA_FILE = new URL('../../src/ai/decider/confidence-line.json', import.meta.url);

type Baseline = { full: Record<Job | 'overall', AccuracyScore> };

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
    accountId: 'confidence-line-eval',
    remoteThreadId: c.id,
    newest: { remoteId: c.id, text: c.input.text },
    input: c.input,
  };
}

function rowOf(c: JobCase, write: RecordWrite | undefined) {
  return confidenceLineRow(
    {
      id: c.id,
      expectedJob: c.job,
      hard: c.hard,
      person: fromPerson(c.input),
      pinned: sureJobOf(c.input, c.input.text) !== undefined,
    },
    write,
  );
}

function hashFile(hash: ReturnType<typeof createHash>, file: URL) {
  hash.update(readFileSync(file));
}

/** `<case count>:<hash>` of the exact corpus JSON bytes in load order. */
function corpusVersion() {
  const hash = createHash('sha256');
  for (const job of JOBS) {
    hashFile(hash, new URL(`./jobs-corpus/${job}.json`, import.meta.url));
  }
  const growth = new URL('./jobs-corpus/growth/', import.meta.url);
  for (const file of readdirSync(growth)
    .filter(name => name.endsWith('.json'))
    .sort()) {
    hashFile(hash, new URL(file, growth));
  }
  return `${loadJobCases().length}:${hash.digest('hex').slice(0, 16)}`;
}

function percent(rate: number) {
  return `${(rate * 100).toFixed(2)}%`;
}

function candidateLines(label: string, candidate: ConfidenceLineCandidate) {
  console.log(
    `${label} wrongly hidden: ${candidate.wronglyHidden}/${candidate.hidden} hidden (${percent(candidate.wronglyHiddenRate)})`,
  );
  console.log(
    `${label} wrong placement: ${candidate.wrongPlacement}/${candidate.total} (${percent(candidate.wrongPlacementRate)})`,
  );
}

function report(result: ConfidenceLineResult, data: ConfidenceLineFile) {
  console.log(`Cases scored: ${result.total}`);
  console.log(
    `Baseline wrong placement: ${result.baseline.wrongPlacement}/${result.baseline.total} (${percent(result.baseline.wrongPlacementRate)})`,
  );
  console.log(`Model: ${data.model}; date: ${data.date}; set: ${data.setVersion}`);
  if (!result.chosen) {
    console.log(`Confidence line: none (${result.reason})`);
    const fallback = result.candidates.find(
      candidate => candidate.sureAt === CONFIDENCE_LINE_FALLBACK,
    );
    if (fallback) candidateLines(`At fallback ${CONFIDENCE_LINE_FALLBACK}:`, fallback);
    const fewest = Math.min(...result.candidates.map(candidate => candidate.wronglyHidden));
    console.log(`Fewest wrongly hidden at any candidate: ${fewest}`);
    return;
  }
  const chosen = result.chosen;
  const passing = result.candidates.filter(candidate => candidate.passes);
  console.log(`Confidence line: ${chosen.sureAt}`);
  console.log(`Passing candidates: ${passing.length}/${result.candidates.length}`);
  candidateLines('Chosen:', chosen);
}

function writeData(data: ConfidenceLineFile, failed: number) {
  if (!process.argv.includes('--write')) {
    console.log('Data file not written; pass --write to update it after checking these numbers.');
    return;
  }
  if (failed) {
    console.log(
      `Data file not written: ${failed} model calls failed, so this is not a clean measurement.`,
    );
    return;
  }
  writeFileSync(DATA_FILE, `${JSON.stringify(data, null, 2)}\n`);
  console.log('Wrote packages/engine/src/ai/decider/confidence-line.json');
}

async function main() {
  const key = process.env.GROQ_API_KEY;
  if (!key) {
    console.log('GROQ_API_KEY is not set; confidence line not measured.');
    return;
  }
  const baseline = JSON.parse(
    readFileSync(new URL('./jobs-corpus/baseline.json', import.meta.url), 'utf8'),
  ) as Baseline;
  const cases = loadJobCases();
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
  const config = {
    ...DEFAULT_DECIDER_CONFIG,
    batchSize: Number(process.env.DECIDER_EVAL_BATCH ?? DEFAULT_DECIDER_CONFIG.batchSize),
    dailyCap: { enabled: false, tokens: 0 },
    sureAt: 0,
  };
  const started = Date.now();
  const writes = await decideMany(cases.map(item), config, {
    transport: { chat, keySource: () => 'env' as const },
    usage,
    now: Date.now,
  });
  const rows = cases.map((c, i) => rowOf(c, writes[i]));
  const result = scoreConfidenceLine(rows, baseline.full.overall);
  const data = confidenceLineData(result, {
    model: `${config.decisions.model} + ${config.thinking.model}`,
    date: new Date().toISOString(),
    setVersion: corpusVersion(),
  });
  report(result, data);
  writeData(data, failed);
  const tokens = usage.spent(localDay(Date.now()));
  console.log(`Calls: ${calls}, failed calls: ${failed}.`);
  console.log(`Tokens: ${tokens}. Time: ${Math.round((Date.now() - started) / 1000)}s.`);
}

await main();
