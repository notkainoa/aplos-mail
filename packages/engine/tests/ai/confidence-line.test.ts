import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AiChatRequest, AiChatTurn } from '../../src/ports/ai';
import type { LaneInput } from '../../src/ports/content';
import { fromPerson } from '../../src/ai/record';
import {
  CONFIDENCE_LINE_FALLBACK,
  confidenceLineData,
  confidenceLineRow,
  decideMany,
  DEFAULT_DECIDER_CONFIG,
  memoryUsage,
  pickConfidenceLine,
  readConfidenceLine,
  scoreConfidenceLine,
  sureJobOf,
  type AccuracyScore,
  type ConfidenceLineRow,
  type DeciderItem,
} from '../../src/ai/decider';
import { loadJobCases, type Job, type JobCase } from './jobs-corpus';

/* The confidence-line scorer and its checked-in measurement, with fake models only: no network and no Groq. */

const NOW = Date.UTC(2026, 11, 11, 12);

type Answer = Record<string, unknown>;
type Script = (req: AiChatRequest) => Answer[];

function fakeTransport(script: Script) {
  const calls: AiChatRequest[] = [];
  return {
    calls,
    keySource: () => 'env' as const,
    async chat(req: AiChatRequest): Promise<AiChatTurn> {
      calls.push(req);
      return {
        content: JSON.stringify({ results: script(req) }),
        toolCalls: [],
        usage: { prompt: 100, completion: 20 },
      };
    },
  };
}

function deps(transport: ReturnType<typeof fakeTransport>) {
  return { transport, usage: memoryUsage(), now: () => NOW };
}

const SHIPPING =
  'Your parcel ships with Pelican Post. Tracking number PP-48213-77. It arrives on 3 December. Nothing else needs doing.';

function laneInput(): LaneInput {
  return {
    message: {
      from: { address: 'pelican@shop.example', name: 'Shop' },
      to: [{ address: 'me@home.example' }],
      cc: [],
      subject: 'Your order',
      date: NOW,
      list: {},
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      roles: ['inbox', 'category.updates'],
    },
    self: ['me@home.example'],
    knownCorrespondent: false,
    userReplied: false,
    userEndedThread: false,
    text: SHIPPING,
  };
}

function deciderItem(): DeciderItem {
  const input = laneInput();
  return {
    accountId: 'acc',
    remoteThreadId: 't1',
    newest: { remoteId: 'm1', text: SHIPPING },
    input,
  };
}

function answer(over: Answer = {}): Answer {
  return {
    id: '1',
    job: 'update',
    confidence: 0.8,
    sure: true,
    kind: 'shipping notices',
    why: 'It says when the parcel arrives.',
    short: null,
    facts: {},
    topics: [],
    ...over,
  };
}

function corpusItem(c: JobCase): DeciderItem {
  return {
    accountId: 'confidence-line-test',
    remoteThreadId: c.id,
    newest: { remoteId: c.id, text: c.input.text },
    input: c.input,
  };
}

function scoredRow(over: Partial<ConfidenceLineRow>): ConfidenceLineRow {
  return {
    id: 'case',
    confidence: 0.9,
    job: 'other',
    section: 'everythingElse',
    treatment: 'hidden',
    sure: true,
    decidedBy: 'decisions',
    expectedJob: 'other',
    hard: false,
    person: false,
    ...over,
  };
}

function baseline(): AccuracyScore {
  const parsed = JSON.parse(
    readFileSync(new URL('./jobs-corpus/baseline.json', import.meta.url), 'utf8'),
  ) as { full: Record<Job | 'overall', AccuracyScore> };
  return parsed.full.overall;
}

test('readConfidenceLine reads a valid measured line and falls back on every unsafe shape', () => {
  assert.equal(readConfidenceLine({ sureAt: 0.72 }), 0.72);
  assert.equal(readConfidenceLine({ sureAt: 0.85 }), 0.85);
  assert.equal(readConfidenceLine({ sureAt: 1 }), 1);
  const invalid = [
    undefined,
    null,
    '0.72',
    {},
    { sureAt: null },
    { sureAt: undefined },
    { sureAt: '0.72' },
    { sureAt: 0 },
    { sureAt: -0.1 },
    { sureAt: 1.01 },
    { sureAt: Number.NaN },
    { sureAt: Number.POSITIVE_INFINITY },
  ];
  for (const value of invalid) {
    assert.equal(readConfidenceLine(value), CONFIDENCE_LINE_FALLBACK);
  }
});

test('DEFAULT_DECIDER_CONFIG reads the checked-in line instead of hard-coding the fallback', () => {
  const checked = JSON.parse(
    readFileSync(new URL('../../src/ai/decider/confidence-line.json', import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
  for (const field of ['sureAt', 'model', 'date', 'setVersion', 'reason', 'summary']) {
    assert.ok(Object.hasOwn(checked, field), field);
  }
  assert.match(String(checked.setVersion), /^\d+:[0-9a-f]{16}$/);
  if (checked.sureAt === null) {
    assert.ok(checked.model === null || typeof checked.model === 'string');
    assert.ok(checked.date === null || typeof checked.date === 'string');
    assert.ok(typeof checked.reason === 'string' && checked.reason.length > 0);
    assert.equal(checked.summary, null);
  } else {
    assert.equal(typeof checked.sureAt, 'number');
    assert.equal(typeof checked.model, 'string');
    assert.equal(typeof checked.date, 'string');
    assert.equal(typeof checked.summary, 'object');
  }
  assert.equal(DEFAULT_DECIDER_CONFIG.sureAt, readConfidenceLine(checked));
  assert.ok(DEFAULT_DECIDER_CONFIG.sureAt > 0 && DEFAULT_DECIDER_CONFIG.sureAt <= 1);
});

test('decideMany uses a measured custom line for escalation', async () => {
  const isThinking = (req: AiChatRequest) =>
    req.model.model === DEFAULT_DECIDER_CONFIG.thinking.model;
  const transport = fakeTransport(req =>
    isThinking(req) ? [answer({ confidence: 0.95 })] : [answer()],
  );
  for (const [sureAt, decidedBy, calls] of [
    [0.72, 'decisions', 1],
    [0.85, 'thinking', 2],
  ] as const) {
    transport.calls.length = 0;
    const config = {
      ...DEFAULT_DECIDER_CONFIG,
      sureAt: readConfidenceLine({ sureAt }),
      dailyCap: { enabled: false, tokens: 0 },
    };
    const [write] = await decideMany([deciderItem()], config, deps(transport));
    assert.equal(write?.decidedBy, decidedBy);
    assert.equal(transport.calls.length, calls);
  }
});

function batchAnswers(req: AiChatRequest): Answer[] {
  const text = req.messages.map(message => message.content ?? '').join('\n');
  return [...text.matchAll(/^Email (\d+)$/gm)].map(match =>
    answer({
      id: match[1],
      job: 'other',
      confidence: 0.6,
      kind: 'mass outreach',
      why: 'The fake model calls it mass outreach.',
    }),
  );
}

test('a fake-model run over the full 980-case corpus records labels and applies the safe-line rule', async () => {
  const cases = loadJobCases();
  assert.equal(cases.length, 980);
  const transport = fakeTransport(batchAnswers);
  const config = {
    ...DEFAULT_DECIDER_CONFIG,
    batchSize: 50,
    dailyCap: { enabled: false, tokens: 0 },
    sureAt: 0,
  };
  const writes = await decideMany(cases.map(corpusItem), config, deps(transport));
  const rows = cases.map((c, i) =>
    confidenceLineRow(
      {
        id: c.id,
        expectedJob: c.job,
        hard: c.hard,
        person: fromPerson(c.input),
        pinned: sureJobOf(c.input, c.input.text) !== undefined,
      },
      writes[i],
    ),
  );
  assert.equal(rows.length, 980);
  assert.equal(rows[0].id, cases[0].id);
  assert.equal(rows[0].expectedJob, cases[0].job);
  assert.equal(rows[0].hard, cases[0].hard);
  assert.equal(rows[0].confidence, writes[0]?.confidence ?? null);
  assert.equal(rows[0].job, writes[0]?.job ?? null);
  assert.equal(rows[0].section, writes[0]?.section ?? null);
  assert.equal(rows[0].treatment, writes[0]?.treatment ?? null);
  assert.equal(rows[0].sure, writes[0]?.sure ?? false);
  assert.equal(rows[0].decidedBy, writes[0]?.decidedBy ?? null);
  assert.ok(rows.some(row => row.decidedBy === 'decisions'));

  const fullResult = scoreConfidenceLine(rows, baseline());
  assert.equal(fullResult.total, 980);
  const factsHidden = rows.filter(
    row =>
      ['ask', 'update', 'newPerson'].includes(row.expectedJob) &&
      row.decidedBy === 'facts' &&
      (row.section === 'everythingElse' || row.treatment === 'hidden'),
  );
  assert.equal(
    fullResult.ok,
    factsHidden.length === 0,
    'sure plain facts that hide visible mail are invariant, so they force a no-safe-line result',
  );
  if (factsHidden.length) {
    assert.equal(fullResult.sureAt, null);
    assert.match(fullResult.reason ?? '', /No threshold/);
  } else {
    assert.equal(fullResult.chosen?.wronglyHidden, 0);
  }

  const wronglyHiddenModelRows = rows
    .filter(
      row =>
        ['ask', 'update', 'newPerson'].includes(row.expectedJob) &&
        row.decidedBy === 'decisions' &&
        row.job === 'other',
    )
    .slice(0, 4);
  const correctlyHiddenRows = rows
    .filter(row => row.expectedJob === 'other' && row.job === 'other')
    .slice(0, 20);
  assert.equal(wronglyHiddenModelRows.length, 4);
  assert.equal(correctlyHiddenRows.length, 20);
  const subset = [...wronglyHiddenModelRows, ...correctlyHiddenRows];
  const result = scoreConfidenceLine(subset, baseline());
  assert.ok(result.ok, result.reason ?? 'no line');
  assert.equal(result.sureAt, 0.61);
  assert.equal(result.chosen?.wronglyHidden, 0);
  assert.ok(result.chosen);
  assert.ok(
    result.chosen.wrongPlacement * baseline().total <=
      (baseline().total - baseline().correct) * result.chosen.total,
    'wrong placement stays no worse than the recorded baseline',
  );
});

test('the scorer picks the lowest threshold with zero wrongly hidden mail', () => {
  const rows = [
    scoredRow({ id: 'visible-wrong', expectedJob: 'ask', confidence: 0.6 }),
    scoredRow({ id: 'hidden-1' }),
    scoredRow({ id: 'hidden-2' }),
    scoredRow({ id: 'hidden-3' }),
  ];
  const result = scoreConfidenceLine(rows, { correct: 3, total: 4 });
  assert.equal(pickConfidenceLine(rows, { correct: 3, total: 4 }), 0.61);
  assert.equal(result.sureAt, 0.61);
  const low = result.candidates.find(candidate => candidate.sureAt === 0.6);
  assert.equal(low?.wronglyHidden, 1);
  assert.equal(low?.hidden, 4);
  assert.equal(low?.passes, false);
  assert.equal(result.chosen?.wronglyHidden, 0);
  assert.equal(result.chosen?.hidden, 3);
  assert.equal(result.chosen?.wrongPlacement, 1);
  assert.equal(result.chosen?.wrongPlacementRate, 0.25);
});

test('the sweep includes observed confidences, not only the grid', () => {
  const rows = [
    scoredRow({ id: 'visible-wrong', expectedJob: 'ask', confidence: 0.727 }),
    scoredRow({ id: 'hidden-1' }),
    scoredRow({ id: 'hidden-2' }),
    scoredRow({ id: 'hidden-3' }),
  ];
  const result = scoreConfidenceLine(rows, { correct: 3, total: 4 });
  const observed = result.candidates.find(candidate => candidate.sureAt === 0.727);
  assert.equal(observed?.wronglyHidden, 1);
  assert.equal(observed?.passes, false);
  assert.equal(result.sureAt, 0.73);
});

test('fact-pinned records do not move in the sweep', () => {
  const base = {
    id: 'pinned-other',
    expectedJob: 'other' as const,
    job: 'other' as const,
    section: 'everythingElse',
    treatment: 'full' as const,
    confidence: 0.1,
  };
  const hiddenAtOne = (pinned: boolean) =>
    scoreConfidenceLine([scoredRow({ ...base, pinned })], { correct: 1, total: 1 }).candidates.find(
      candidate => candidate.sureAt === 1,
    )?.hidden;
  assert.equal(hiddenAtOne(true), 1);
  assert.equal(hiddenAtOne(false), 0);
});

test('mail filed into receipts and records counts as not shown even when its treatment is full', () => {
  const rows = [
    scoredRow({
      expectedJob: 'ask',
      job: 'record',
      section: 'records',
      treatment: 'full',
      confidence: 1,
    }),
  ];
  const result = scoreConfidenceLine(rows, { correct: 0, total: 1 });
  const atOne = result.candidates.find(candidate => candidate.sureAt === 1);
  assert.equal(atOne?.hidden, 1);
  assert.equal(atOne?.wronglyHidden, 1);
  assert.equal(result.ok, false);
});

test('a visible job hidden even at confidence 1 means no safe line rather than an unsafe pick', () => {
  const rows = [scoredRow({ expectedJob: 'newPerson', confidence: 1 })];
  const result = scoreConfidenceLine(rows, { correct: 0, total: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.sureAt, null);
  assert.match(result.reason ?? '', /No threshold/);
  const data = confidenceLineData(result, {
    model: 'fake-model',
    date: '2026-12-11T00:00:00.000Z',
    setVersion: '980:test',
  });
  assert.equal(data.sureAt, null);
  assert.equal(readConfidenceLine(data), CONFIDENCE_LINE_FALLBACK);
});

test('the no-worse bar is part of the pick, not just a reported number', () => {
  const rows = [
    scoredRow({
      id: 'wrong-visible-job',
      expectedJob: 'ask',
      job: 'update',
      section: 'updates',
      treatment: 'full',
    }),
    scoredRow({ id: 'right-hidden' }),
  ];
  const result = scoreConfidenceLine(rows, { correct: 3, total: 4 });
  assert.equal(result.ok, false);
  assert.equal(result.sureAt, null);
  assert.equal(
    result.candidates.every(candidate => !candidate.passes),
    true,
  );
});

test('the scorer shapes valid checked-in data with exact summary counts', () => {
  const rows = [
    scoredRow({ id: 'visible-wrong', expectedJob: 'update', confidence: 0.6 }),
    scoredRow({ id: 'hidden-1' }),
    scoredRow({ id: 'hidden-2' }),
    scoredRow({ id: 'hidden-3' }),
  ];
  const result = scoreConfidenceLine(rows, { correct: 3, total: 4 });
  const data = confidenceLineData(result, {
    model: 'fake-decisions + fake-thinking',
    date: '2026-12-11T00:00:00.000Z',
    setVersion: '980:test',
  });
  assert.equal(data.sureAt, 0.61);
  assert.equal(data.model, 'fake-decisions + fake-thinking');
  assert.equal(data.date, '2026-12-11T00:00:00.000Z');
  assert.equal(data.setVersion, '980:test');
  assert.equal(data.reason, null);
  assert.deepEqual(data.summary, {
    total: 4,
    hidden: 3,
    wronglyHidden: 0,
    wronglyHiddenRate: 0,
    wrongPlacement: 1,
    wrongPlacementRate: 0.25,
    baselineWrongPlacement: 1,
    baselineTotal: 4,
    baselineWrongPlacementRate: 0.25,
  });
  assert.equal(readConfidenceLine(data), 0.61);
  assert.deepEqual(JSON.parse(JSON.stringify(data)), data);
});
