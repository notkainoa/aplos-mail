import measuredLine from './confidence-line.json' with { type: 'json' };
import type { Job } from '../jobs';
import { JOB_SECTION, type DecidedBy, type RecordWrite, type Treatment } from '../record';

/**
 * The confidence line (RETHINK.md Part 1 item 9). The checked-in measurement is small JSON so the portable engine can
 * bundle it without a filesystem; until a live model run measures it, `sureAt` is null and the fallback line is used.
 */

export const CONFIDENCE_LINE_FALLBACK = 0.8;
/** Lowest confidence threshold the scorer or reader accepts; below 0.5 a model is below even odds. */
export const MIN_CONFIDENCE_LINE = 0.5;

export interface AccuracyScore {
  correct: number;
  total: number;
}

export interface ConfidenceLineSummary {
  total: number;
  hidden: number;
  wronglyHidden: number;
  wronglyHiddenRate: number;
  wrongPlacement: number;
  wrongPlacementRate: number;
  baselineWrongPlacement: number;
  baselineTotal: number;
  baselineWrongPlacementRate: number;
}

/** The checked-in measurement file. `sureAt: null` is a safe unmeasured or failed measurement, never a line at zero. */
export interface ConfidenceLineFile {
  sureAt: number | null;
  model: string | null;
  date: string | null;
  setVersion: string | null;
  reason: string | null;
  summary: ConfidenceLineSummary | null;
}

export interface ConfidenceLineIdentity {
  id: string;
  expectedJob: Job;
  hard: boolean;
  /** Whether the newest email is from a person; it decides where an unsure hidden-side guess stays visible. */
  person?: boolean;
  /** Whether the plain facts already pinned the job; the confidence line does not move those records. */
  pinned?: boolean;
}

/** One scored email. The first six decision fields mirror its record; the label fields come from Job 2's corpus. */
export interface ConfidenceLineRow extends ConfidenceLineIdentity {
  confidence: number | null;
  job: Job | null;
  section: string | null;
  treatment: Treatment | null;
  sure: boolean;
  decidedBy: DecidedBy | null;
}

export interface ConfidenceLineCandidate {
  sureAt: number;
  total: number;
  hidden: number;
  wronglyHidden: number;
  wronglyHiddenRate: number;
  wrongPlacement: number;
  wrongPlacementRate: number;
  passes: boolean;
}

export interface ConfidenceLineResult {
  ok: boolean;
  sureAt: number | null;
  reason: string | null;
  total: number;
  baseline: AccuracyScore & {
    wrongPlacement: number;
    wrongPlacementRate: number;
  };
  chosen: ConfidenceLineCandidate | null;
  candidates: ConfidenceLineCandidate[];
}

export interface ConfidenceLineMeta {
  model: string;
  date: string;
  setVersion: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Reads the measured line, falling back whenever the file is absent, unmeasured or malformed. */
export function readConfidenceLine(...args: [] | [data: unknown]): number {
  const source = args.length === 0 ? measuredLine : args[0];
  if (!isObject(source)) return CONFIDENCE_LINE_FALLBACK;
  const sureAt = source.sureAt;
  return typeof sureAt === 'number' &&
    Number.isFinite(sureAt) &&
    sureAt >= MIN_CONFIDENCE_LINE &&
    sureAt <= 1
    ? sureAt
    : CONFIDENCE_LINE_FALLBACK;
}

/** Records one corpus email's decided record beside its human label. */
export function confidenceLineRow(
  identity: ConfidenceLineIdentity,
  write: RecordWrite | undefined,
): ConfidenceLineRow {
  return {
    ...identity,
    confidence: write?.confidence ?? null,
    job: write?.job ?? null,
    section: write?.section ?? null,
    treatment: write?.treatment ?? null,
    sure: write?.sure ?? false,
    decidedBy: write?.decidedBy ?? null,
  };
}

const HIDDEN_SIDE = new Set<Job>(['record', 'other']);
/** Everything else is hidden; receipts and records are filed and searchable, never shown (RETHINK.md Part 2). */
const NOT_SHOWN_SECTIONS = new Set(['everythingElse', 'records']);
const MUST_STAY_VISIBLE = new Set<Job>(['ask', 'update', 'newPerson']);
const GRID_STEPS = 100;
const MIN_GRID_STEP = Math.round(MIN_CONFIDENCE_LINE * GRID_STEPS);

/** Every grid step at or above `MIN_CONFIDENCE_LINE` and observed confidence in `[0.5, 1]`, ascending. */
export function confidenceLineCandidates(rows: readonly ConfidenceLineRow[]): number[] {
  const values = new Map<string, number>();
  const add = (value: number) => {
    if (Number.isFinite(value) && value >= MIN_CONFIDENCE_LINE && value <= 1) {
      values.set(String(value), value);
    }
  };
  for (let step = MIN_GRID_STEP; step <= GRID_STEPS; step += 1) {
    add(step / GRID_STEPS);
  }
  for (const row of rows) {
    if (row.confidence !== null) add(row.confidence);
  }
  return [...values.values()].sort((a, b) => a - b);
}

interface Outcome {
  job: Job | null;
  section: string | null;
  treatment: Treatment | null;
  hidden: boolean;
}

const recordedOutcome = (row: ConfidenceLineRow): Outcome => ({
  job: row.job,
  section: row.section,
  treatment: row.treatment,
  hidden: NOT_SHOWN_SECTIONS.has(row.section ?? '') || row.treatment === 'hidden',
});

/**
 * Re-places one already measured model answer at a candidate line. Facts and fact-pinned records do not move: their
 * placement is not the model's stated confidence. A model answer below the line is unsure, so a hidden-side guess
 * becomes full and visible.
 * This is calibration of the recorded final answers; it does not speculate about different escalation answers.
 */
function outcomeAt(row: ConfidenceLineRow, sureAt: number): Outcome {
  if (!row.job) return { job: null, section: null, treatment: null, hidden: false };
  if (row.decidedBy === 'facts' || row.pinned) return recordedOutcome(row);
  const confident =
    row.sure && row.confidence !== null && row.confidence >= sureAt && row.confidence <= 1;
  if (confident) return recordedOutcome(row);
  const hiddenSide = HIDDEN_SIDE.has(row.job);
  return {
    job: row.job,
    section: hiddenSide ? (row.person ? 'needsYou' : 'updates') : JOB_SECTION[row.job],
    treatment: 'full',
    hidden: false,
  };
}

function validScore(score: AccuracyScore) {
  return (
    Number.isSafeInteger(score.correct) &&
    Number.isSafeInteger(score.total) &&
    score.total > 0 &&
    score.correct >= 0 &&
    score.correct <= score.total
  );
}

function scoreCandidate(
  rows: readonly ConfidenceLineRow[],
  sureAt: number,
  baseline: AccuracyScore,
): ConfidenceLineCandidate {
  let hidden = 0;
  let wronglyHidden = 0;
  let wrongPlacement = 0;
  for (const row of rows) {
    const outcome = outcomeAt(row, sureAt);
    const hiddenNow = outcome.hidden;
    const wronglyHiddenNow = MUST_STAY_VISIBLE.has(row.expectedJob) && hiddenNow;
    const wronglyVisibleNow = HIDDEN_SIDE.has(row.expectedJob) && !hiddenNow;
    if (hiddenNow) hidden += 1;
    if (wronglyHiddenNow) wronglyHidden += 1;
    // Job 2's baseline measures the job; visible mail hidden away or hidden-side mail leaked onto Home also counts.
    if (outcome.job !== row.expectedJob || wronglyHiddenNow || wronglyVisibleNow) {
      wrongPlacement += 1;
    }
  }
  const total = rows.length;
  const baselineWrong = baseline.total - baseline.correct;
  const noWorse = wrongPlacement * baseline.total <= baselineWrong * total;
  return {
    sureAt,
    total,
    hidden,
    wronglyHidden,
    wronglyHiddenRate: hidden ? wronglyHidden / hidden : 0,
    wrongPlacement,
    wrongPlacementRate: total ? wrongPlacement / total : 0,
    passes: sureAt >= MIN_CONFIDENCE_LINE && total > 0 && wronglyHidden === 0 && noWorse,
  };
}

function baselineOf(score: AccuracyScore) {
  if (!validScore(score)) throw new Error('The confidence-line baseline score is invalid');
  const wrongPlacement = score.total - score.correct;
  return {
    ...score,
    wrongPlacement,
    wrongPlacementRate: wrongPlacement / score.total,
  };
}

const NO_SAFE_LINE = `No threshold at or above ${MIN_CONFIDENCE_LINE} has zero wrongly hidden mail and stays no worse than the baseline`;

/**
 * Scores every candidate line and picks the lowest usable one. There is no silent unsafe pick: if no candidate has
 * zero wrongly hidden mail while staying no worse than Job 2's baseline, the result is a failure with `sureAt: null`.
 */
export function scoreConfidenceLine(
  rows: readonly ConfidenceLineRow[],
  baselineScore: AccuracyScore,
): ConfidenceLineResult {
  const baseline = baselineOf(baselineScore);
  const candidates = confidenceLineCandidates(rows).map(sureAt =>
    scoreCandidate(rows, sureAt, baselineScore),
  );
  const chosen = candidates.find(candidate => candidate.passes) ?? null;
  const reason = rows.length ? NO_SAFE_LINE : 'No emails were scored';
  return {
    ok: chosen !== null,
    sureAt: chosen?.sureAt ?? null,
    reason: chosen ? null : reason,
    total: rows.length,
    baseline,
    chosen,
    candidates,
  };
}

export function pickConfidenceLine(
  rows: readonly ConfidenceLineRow[],
  baseline: AccuracyScore,
): number | null {
  return scoreConfidenceLine(rows, baseline).sureAt;
}

/** Shapes a measurement for the checked-in file; a failed measurement writes `null`, which reads as the fallback. */
export function confidenceLineData(
  result: ConfidenceLineResult,
  meta: ConfidenceLineMeta,
): ConfidenceLineFile {
  const chosen = result.chosen;
  return {
    sureAt: result.ok ? result.sureAt : null,
    model: meta.model,
    date: meta.date,
    setVersion: meta.setVersion,
    reason: result.ok ? null : result.reason,
    summary: chosen
      ? {
          total: chosen.total,
          hidden: chosen.hidden,
          wronglyHidden: chosen.wronglyHidden,
          wronglyHiddenRate: chosen.wronglyHiddenRate,
          wrongPlacement: chosen.wrongPlacement,
          wrongPlacementRate: chosen.wrongPlacementRate,
          baselineWrongPlacement: result.baseline.wrongPlacement,
          baselineTotal: result.baseline.total,
          baselineWrongPlacementRate: result.baseline.wrongPlacementRate,
        }
      : null,
  };
}
