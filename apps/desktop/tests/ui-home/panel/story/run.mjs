// node apps/desktop/tests/ui-home/panel/story/run.mjs [--live] [--shots] [--out dir]
// --live runs the live path: the real wall and the core over a fake of the record API, instead of the fake host.
// Builds the Home panel story (Home in a sandboxed frame, fed by the fake host until the real panel
// host lands on next), then measures the DESIGN §5 budgets in Chrome against 10,000 conversations:
// scroll frames, ten E presses, J/K. With --shots it also saves a screenshot of every state.
// Key-to-paint includes waiting for the next frame, so it is judged against the same wait for a key
// that changes nothing. CHROME_PATH picks the browser; otherwise Playwright's own Chromium is used.
import { build } from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PANEL_MAIN = path.join(HERE, '../../../../src/renderer/screens/home/panel/main.ts');
const args = process.argv.slice(2);
const shots = args.includes('--shots');
const live = args.includes('--live');
// --serve only builds and serves the story, for looking at it by hand.
const outFlag = args.indexOf('--out');
const out =
  outFlag >= 0
    ? path.resolve(args[outFlag + 1])
    : fs.mkdtempSync(path.join(os.tmpdir(), 'home-story-'));
const BUDGET = {
  scrollP95: 16.7,
  stateP95: 8,
  paintP95: 16.7,
  paintMax: 50,
  burstFrameMax: 33,
  moveMax: 50,
};

async function bundle(dir) {
  await build({
    entryPoints: {
      core: path.join(HERE, live ? 'liveStoryCore.ts' : 'storyCore.ts'),
      panel: PANEL_MAIN,
    },
    bundle: true,
    format: 'esm',
    outdir: dir,
    logLevel: 'error',
  });
  for (const page of ['core.html', 'panel.html'])
    fs.copyFileSync(path.join(HERE, page), path.join(dir, page));
}

function serve(dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  const server = http.createServer((request, response) => {
    const name = path.basename(new URL(request.url, 'http://x').pathname);
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    // The frame's origin is opaque, so its module script is a cross-origin fetch.
    response.writeHead(200, {
      'content-type': types[path.extname(name)] ?? 'text/plain',
      'access-control-allow-origin': '*',
    });
    response.end(fs.readFileSync(file));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const round = n => Math.round(n * 100) / 100;
  return {
    n: sorted.length,
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted.at(-1) ?? 0),
  };
}

async function openStory(browser, base, query, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, ...options });
  await page.goto(`${base}/core.html${query}`);
  const frame = await waitForFrame(page);
  await frame.waitForSelector('.hp-scroll');
  return { page, frame };
}

async function waitForFrame(page) {
  for (;;) {
    const frame = page.frames().find(f => f.url().endsWith('panel.html'));
    if (frame) return frame;
    await page.waitForTimeout(20);
  }
}

async function ready(frame) {
  await frame.waitForFunction(
    () =>
      document.querySelectorAll('.hp-row').length > 0 ||
      document.querySelector('.hp-status')?.textContent,
  );
  await frame.locator('.hp-scroll').focus();
}

/** Scrolls the whole 10,000-conversation Home, one step a frame, timing every frame. */
function scrollAll() {
  const scroller = document.querySelector('.hp-scroll');
  const frames = Math.min(1500, Math.ceil(scroller.scrollHeight / 120));
  const step = (scroller.scrollHeight - scroller.clientHeight) / frames;
  const gaps = [];
  let nodes = 0;
  return new Promise(resolve => {
    let last = 0;
    let done = 0;
    function tick(now) {
      if (last) gaps.push(now - last);
      last = now;
      nodes = Math.max(nodes, scroller.querySelectorAll('.hp-row').length);
      if (done === frames) {
        resolve({ gaps, nodes, height: scroller.scrollHeight });
        return;
      }
      done += 1;
      scroller.scrollTop = step * done;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
}

/** Times each key in the panel: keydown to state, and keydown to the next frame. */
function watchKeys() {
  const log = { state: [], paint: [], gaps: [] };
  window.addEventListener('keydown', event => {
    const start = event.timeStamp;
    queueMicrotask(() => log.state.push(performance.now() - start));
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => log.paint.push(performance.now() - start);
      channel.port2.postMessage(0);
    });
  });
  let last = 0;
  function tick(now) {
    if (last) log.gaps.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  window.__keys = log;
  window.homeCount = () =>
    Number(document.querySelector('.hp-row [role="option"]')?.getAttribute('aria-setsize') ?? 0);
}

const ROUNDS = 3;

async function presses(page, keys, gap) {
  for (const key of keys) {
    await page.keyboard.press(key);
    await page.waitForTimeout(gap);
  }
}

async function takeKeys(frame) {
  return frame.evaluate(() => {
    const taken = structuredClone(window.__keys);
    window.__keys.state.length = 0;
    window.__keys.paint.length = 0;
    window.__keys.gaps.length = 0;
    return taken;
  });
}

/** One round, as the wall spike ran it: warm-up J/K, 200 J/K 30 ms apart, ten E 200 ms apart, then
 * 40 keys Home does not run, whose paint time is this machine's own frame wait. */
async function round(browser, base) {
  const { page, frame } = await openStory(browser, base, '?n=10000');
  await ready(frame);
  const scroll = await frame.evaluate(scrollAll);
  await frame.evaluate(() => {
    document.querySelector('.hp-scroll').scrollTop = 0;
  });
  await frame.locator('.hp-scroll').focus();
  await frame.evaluate(watchKeys);
  await presses(
    page,
    Array.from({ length: 40 }, (_, i) => (i % 2 ? 'k' : 'j')),
    30,
  );
  await takeKeys(frame);
  await presses(
    page,
    Array.from({ length: 200 }, (_, i) => (i % 5 < 3 ? 'j' : 'k')),
    30,
  );
  const moves = await takeKeys(frame);
  const before = await frame.evaluate(() => homeCount());
  await presses(page, Array(10).fill('e'), 200);
  const burst = await takeKeys(frame);
  const after = await frame.evaluate(() => homeCount());
  await presses(page, Array(40).fill('q'), 30);
  const idle = await takeKeys(frame);
  await page.close();
  return { scroll, moves, burst, removed: before - after, idle };
}

async function perf(browser, base) {
  const rounds = [];
  for (let i = 0; i < ROUNDS; i += 1) rounds.push(await round(browser, base));
  const pool = pick => rounds.flatMap(pick);
  return {
    rounds: ROUNDS,
    scroll: {
      ...stats(pool(r => r.scroll.gaps)),
      rowsInDom: Math.max(...rounds.map(r => r.scroll.nodes)),
      heightPx: rounds[0].scroll.height,
    },
    burst: {
      keys: pool(r => r.burst.paint).length,
      removed: rounds.reduce((sum, r) => sum + r.removed, 0),
      state: stats(pool(r => r.burst.state)),
      paint: stats(pool(r => r.burst.paint)),
      frameMax: stats(pool(r => r.burst.gaps)).max,
    },
    move: { state: stats(pool(r => r.moves.state)), paint: stats(pool(r => r.moves.paint)) },
    floor: { paint: stats(pool(r => r.idle.paint)) },
  };
}

/** Paint counts against Home only past what a key that changes nothing costs on this machine. */
function paintOver(paint, floor) {
  return paint > BUDGET.paintP95 && paint > floor + 1;
}

function verdict(result) {
  const fails = [];
  const floor = result.floor.paint.p95;
  if (result.scroll.p95 > BUDGET.scrollP95) fails.push(`scroll p95 ${result.scroll.p95}ms`);
  const presses = 10 * result.rounds;
  if (result.burst.keys !== presses)
    fails.push(`only ${result.burst.keys} of ${presses} E presses landed`);
  if (result.burst.removed !== presses)
    fails.push(`E took ${result.burst.removed} of ${presses} rows off`);
  if (result.burst.state.p95 > BUDGET.stateP95)
    fails.push(`E key-to-state p95 ${result.burst.state.p95}ms`);
  if (paintOver(result.burst.paint.p95, floor))
    fails.push(`E key-to-paint p95 ${result.burst.paint.p95}ms`);
  if (result.burst.paint.max > BUDGET.paintMax)
    fails.push(`E key-to-paint max ${result.burst.paint.max}ms`);
  if (result.burst.frameMax > BUDGET.burstFrameMax)
    fails.push(`a ${result.burst.frameMax}ms frame in the E burst`);
  if (result.move.state.p95 > BUDGET.stateP95)
    fails.push(`J/K key-to-state p95 ${result.move.state.p95}ms`);
  if (result.move.paint.max > BUDGET.moveMax) fails.push(`J/K max ${result.move.paint.max}ms`);
  return fails;
}

const STATES = [
  { name: 'home', query: '', keys: ['j'] },
  { name: 'night', query: '?scheme=night', keys: ['j'] },
  { name: 'loading', query: '?delay=4000', wait: 400 },
  { name: 'done-undo', query: '', keys: ['e'] },
  { name: 'refused-retry', query: '?refuse', keys: ['e'] },
  { name: 'read-refused', query: '?refuseRead' },
  { name: 'selection', query: '', keys: ['x', 'j', 'j', 'Shift+X'] },
  { name: 'why', query: '', keys: ['j', 'i'] },
  { name: 'empty-cleared', query: '', keys: ['e', 'e', 'e', 'e', 'e', 'e', 'e'] },
  { name: 'empty', query: '?empty' },
  { name: 'no-ai', query: '?noAi', keys: ['j'] },
  { name: 'new-held', query: '?arrive=600', hover: true, wait: 1500 },
  { name: 'roomy', query: '?density=roomy', keys: ['j', 'j'] },
  { name: 'reduced-motion', query: '', keys: ['j'], options: { reducedMotion: 'reduce' } },
];

async function screenshots(browser, base) {
  const saved = [];
  for (const state of STATES) {
    const { page, frame } = await openStory(browser, base, state.query, state.options);
    if (state.hover) {
      await ready(frame);
      await page.mouse.move(400, 300);
    }
    if (state.wait) await page.waitForTimeout(state.wait);
    else await ready(frame);
    for (const key of state.keys ?? []) await page.keyboard.press(key);
    await page.waitForTimeout(250);
    const file = path.join(out, `home-${state.name}.png`);
    await page.screenshot({ path: file });
    saved.push(file);
    await page.close();
  }
  return saved;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-story-build-'));
await bundle(dir);
const server = await serve(dir);
const base = `http://127.0.0.1:${server.address().port}`;
if (args.includes('--serve')) {
  console.log(`${base}/core.html`);
  await new Promise(() => {});
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--disable-gpu-vsync', '--disable-frame-rate-limit'],
});
try {
  const result = await perf(browser, base);
  console.log(JSON.stringify(result, null, 2));
  const fails = verdict(result);
  console.log(fails.length ? `OVER BUDGET: ${fails.join('; ')}` : 'within the DESIGN §5 budgets');
  if (shots) console.log((await screenshots(browser, base)).join('\n'));
  process.exitCode = fails.length ? 1 : 0;
} finally {
  await browser.close();
  server.close();
}
