// Summaries of the wall spike's raw samples against DESIGN.md section 5's budgets.
export const BUDGETS = { stateP95: 8, paintP95: 16.7, paintCap: 50, burstFrame: 33 };

const round = value =>
  value === null || value === undefined ? null : Math.round(value * 100) / 100;

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

function spread(values) {
  return {
    p50: round(percentile(values, 0.5)),
    p95: round(percentile(values, 0.95)),
    max: round(values.length ? Math.max(...values) : null),
  };
}

function pool(reports) {
  return {
    samples: reports.flatMap(r => r.samples),
    frames: reports.flatMap(r => r.frames),
    loaf: reports.flatMap(r => r.loaf),
    slowEvents: reports.flatMap(r => r.slowEvents),
  };
}

function summarisePhase(reports) {
  const pooled = pool(reports);
  const confirms = pooled.samples.map(s => s.confirm).filter(v => v !== null);
  return {
    keys: pooled.samples.length,
    state: spread(pooled.samples.map(s => s.state)),
    paint: spread(pooled.samples.map(s => s.paint)),
    confirm: spread(confirms),
    frames: { count: pooled.frames.length, ...spread(pooled.frames) },
    longFrames: pooled.loaf.length,
    slowKeydowns: pooled.slowEvents.length,
  };
}

function roundOk(run) {
  const jk = run.jk.samples.length === 200 && run.jkFocusOk;
  const e10 = run.e10.handled.done === 10 && run.e10.confirmed === 10;
  return jk && e10;
}

function verdict(jk, e10, runs) {
  const both = [jk, e10];
  const state = both.every(p => p.state.p95 <= BUDGETS.stateP95);
  const paint = both.every(p => p.paint.p95 <= BUDGETS.paintP95 && p.paint.max <= BUDGETS.paintCap);
  const noDrop = runs.every(roundOk);
  const burst = e10.frames.max !== null && e10.frames.max <= BUDGETS.burstFrame;
  const retry = runs.every(run => run.refusal.pass);
  const coreKeys = runs.every(run => run.coreKeys.pass);
  const pass = state && paint && noDrop && burst && retry && coreKeys;
  return { state, paint, noDrop, burst, retry, coreKeys, pass };
}

export function summarise(runs) {
  const jk = summarisePhase(runs.map(run => run.jk));
  const e10 = summarisePhase(runs.map(run => run.e10));
  return { rounds: runs.length, jk, e10, verdict: verdict(jk, e10, runs) };
}

const yes = ok => (ok ? 'pass' : 'FAIL');

export function table(results) {
  const head = ['', ...results.map(r => r.mode)];
  const rows = [
    ['Keys measured (J/K / E)', r => `${r.summary.jk.keys} / ${r.summary.e10.keys}`],
    [
      'Key to state p95 (J/K / E), ms',
      r => `${r.summary.jk.state.p95} / ${r.summary.e10.state.p95}`,
    ],
    [
      'Key to next paint p95 (J/K / E), ms',
      r => `${r.summary.jk.paint.p95} / ${r.summary.e10.paint.p95}`,
    ],
    [
      'Key to next paint max (J/K / E), ms',
      r => `${r.summary.jk.paint.max} / ${r.summary.e10.paint.max}`,
    ],
    ['Key to core confirm p95 (E), ms', r => `${r.summary.e10.confirm.p95}`],
    ['Every round: no dropped key, focus lands right', r => yes(r.summary.verdict.noDrop)],
    ['10 E in 2 s: longest frame, ms', r => `${r.summary.e10.frames.max}`],
    ['Refused change back with Retry', r => yes(r.summary.verdict.retry)],
    [
      'Esc and Cmd+K caught by the core first',
      r => `${yes(r.summary.verdict.coreKeys)} (${r.coreKeysHow})`,
    ],
    ['Panel process', r => r.process],
    ['Budgets met', r => yes(r.summary.verdict.pass)],
  ];
  const line = cells => `| ${cells.join(' | ')} |`;
  const body = rows.map(([label, cell]) => line([label, ...results.map(cell)]));
  return [line(head), line(head.map(() => '---')), ...body].join('\n');
}
