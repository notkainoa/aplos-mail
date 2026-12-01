import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { jobFor } from '../../src/ai/jobs';
import { JOBS, loadJobCases, loadOriginalCases, type Job } from './jobs-corpus';

interface Score {
  correct: number;
  total: number;
}

type Baseline = Record<'original' | 'full', Record<Job | 'overall', Score>>;
type Row = { id: string; job: Job; hard: boolean; result: ReturnType<typeof jobFor> };

function score(rows: Row[]): Score {
  return { correct: rows.filter(row => row.job === row.result.job).length, total: rows.length };
}

function noWorse(current: Score, baseline: Score, label: string) {
  for (const value of [current, baseline]) {
    assert.ok(Number.isSafeInteger(value.correct) && Number.isSafeInteger(value.total), label);
    assert.ok(value.total > 0 && value.correct >= 0 && value.correct <= value.total, label);
  }
  assert.ok(
    current.correct * baseline.total >= baseline.correct * current.total,
    `${label}: ${current.correct}/${current.total} is below ${baseline.correct}/${baseline.total}`,
  );
}

function display(value: Score) {
  const percent = value.total ? `${((100 * value.correct) / value.total).toFixed(1)}%` : 'n/a';
  return `${value.correct}/${value.total} (${percent})`;
}

function report(rows: Row[]) {
  console.log('Full-set accuracy');
  console.log('Job       | Easy correct/total | Hard correct/total | Overall correct/total');
  for (const job of [...JOBS, 'overall'] as const) {
    const group = rows.filter(row => job === 'overall' || row.job === job);
    const cells = [false, true, undefined].map(hard =>
      display(score(group.filter(row => hard === undefined || row.hard === hard))),
    );
    console.log(`${job.padEnd(9)} | ${cells.join(' | ')}`);
  }
  const sure = rows.filter(row => row.result.confidence === 'sure');
  console.log(`Full sure accuracy: ${display(score(sure))}`);
  console.log(`Full sure share: ${display({ correct: sure.length, total: rows.length })}`);
  const hidden = rows.filter(row => row.result.job === 'other' && row.job !== 'other');
  for (const confidence of ['sure', 'unsure'] as const) {
    const group = hidden.filter(row => row.result.confidence === confidence);
    console.log(`Wrongly hidden (${confidence}): ${group.length}`);
    for (const row of group) {
      console.log(`${row.id}: expected ${row.job} → other (${confidence})`);
    }
  }
  const wrongSure = sure.filter(row => row.job !== row.result.job);
  console.log(`Wrong sure answers: ${wrongSure.length}`);
  for (const row of wrongSure) {
    console.log(`${row.id}: ${row.job} → ${row.result.job} (sure)`);
  }
}

test('original and full corpus accuracy never fall below their recorded ratios', () => {
  const baseline = JSON.parse(
    readFileSync(new URL('./jobs-corpus/baseline.json', import.meta.url), 'utf8'),
  ) as Baseline;
  for (const partition of ['original', 'full'] as const) {
    const cases = partition === 'original' ? loadOriginalCases() : loadJobCases();
    const rows = cases.map(c => ({ id: c.id, job: c.job, hard: c.hard, result: jobFor(c.input) }));
    if (partition === 'full') report(rows);
    for (const job of [...JOBS, 'overall'] as const) {
      const group = rows.filter(row => job === 'overall' || row.job === job);
      noWorse(score(group), baseline[partition][job], `${partition}/${job}`);
    }
  }
});

test('accuracy regression compares ratios rather than counts and rejects empty scores', () => {
  noWorse({ correct: 6, total: 8 }, { correct: 3, total: 4 }, 'equal');
  noWorse({ correct: 4, total: 4 }, { correct: 3, total: 4 }, 'improved');
  assert.throws(() => noWorse({ correct: 5, total: 8 }, { correct: 3, total: 4 }, 'regressed'));
  assert.throws(() => noWorse({ correct: 0, total: 0 }, { correct: 3, total: 4 }, 'empty'));
  assert.throws(() =>
    noWorse({ correct: 1, total: 4 }, { correct: 0, total: 0 }, 'empty baseline'),
  );
  assert.throws(() => noWorse({ correct: 5, total: 4 }, { correct: 3, total: 4 }, 'invalid'));
});
