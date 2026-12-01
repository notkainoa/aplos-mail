// Wall spike (Job 6 Part A, RETHINK.md Part 3 item 30): the same Home-like panel inside the window,
// in a sandboxed frame with its own origin, and in a separate view in its own process, measured
// against DESIGN.md section 5's key budgets. Run it with `npm run perf:wall-spike`; see RESULT.md.
// macOS keeps the window hidden (tests/perf/timing-spike/RESULT.md) unless SPIKE_REAL_KEYS=1; Linux shows it.
import {
  app,
  BrowserWindow,
  MessageChannelMain,
  WebContentsView,
  protocol,
  session,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catchCoreKeys, createCore } from './core/core.mjs';
import { drive } from './core/driver.mjs';
import { attachInput, electronInput } from './core/input.mjs';
import { osInput } from './core/os-input.mjs';
import { summarise, table } from './core/stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(HERE, 'core', 'preload.cjs');
const KEYS = JSON.parse(fs.readFileSync(path.join(HERE, 'core', 'keys.json'), 'utf8'));
const COUNT = 10_000;
const ROUNDS = Number(process.env.SPIKE_ROUNDS || 3);
const SIZE = { width: 1440, height: 900 };
const PANEL_PARTITION = 'wall-panel';
const MODES = (process.env.SPIKE_MODES || 'inside,frame,view').split(',');
const outDir = process.env.SPIKE_OUT || path.join(app.getPath('temp'), 'aplos-wall-spike');
const CLICK_RETRY = "document.querySelector('[data-retry]:not([hidden])')?.click()";
const FOCUS_PANEL = "window.focus(); document.getElementById('list').focus()";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

protocol.registerSchemesAsPrivileged([
  { scheme: 'aplos-core', privileges: { standard: true, secure: true } },
  { scheme: 'aplos-panel', privileges: { standard: true, secure: true } },
]);
app.setActivationPolicy?.('accessory');

function serveFrom(root) {
  return request => {
    const file = path.normalize(path.join(root, decodeURIComponent(new URL(request.url).pathname)));
    if (!file.startsWith(root + path.sep)) return new Response('not found', { status: 404 });
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    return new Response(fs.readFileSync(file), { headers: { 'content-type': type } });
  };
}

function registerProtocols() {
  protocol.handle('aplos-core', serveFrom(HERE));
  protocol.handle('aplos-panel', serveFrom(path.join(HERE, 'panel')));
  session
    .fromPartition(PANEL_PARTITION)
    .protocol.handle('aplos-panel', serveFrom(path.join(HERE, 'panel')));
}

const webPreferences = extra => ({
  preload: PRELOAD,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  backgroundThrottling: false,
  ...extra,
});

function newWindow() {
  // A hidden window paints on a 1 s timer on Linux, so Linux shows it. macOS keeps it hidden
  // unless real keys are on: System Events types into the frontmost window.
  const realMacKeys = process.platform === 'darwin' && process.env.SPIKE_REAL_KEYS === '1';
  const shown = process.platform === 'linux' || realMacKeys;
  const show = (process.env.SPIKE_SHOW ?? (shown ? '1' : '0')) === '1';
  return new BrowserWindow({ show, ...SIZE, webPreferences: webPreferences() });
}

async function openInside(win) {
  await win.loadURL('aplos-core://app/core/inside.html');
  return {
    target: win.webContents,
    portOwner: win.webContents,
    clickRetry: () => win.webContents.executeJavaScript(CLICK_RETRY),
    process: "the core's renderer",
  };
}

async function openFrame(win) {
  await win.loadURL('aplos-core://app/core/frame.html');
  const frame = win.webContents.mainFrame.frames[0];
  const own = frame.osProcessId !== win.webContents.mainFrame.osProcessId;
  return {
    target: win.webContents,
    portOwner: win.webContents,
    clickRetry: () => frame.executeJavaScript(CLICK_RETRY),
    focus: () => frame.executeJavaScript(FOCUS_PANEL),
    process: own ? 'its own renderer' : "the core's renderer",
    origin: frame.origin,
  };
}

async function openView(win) {
  await win.loadURL('aplos-core://app/core/view.html');
  const view = new WebContentsView({
    webPreferences: webPreferences({ partition: PANEL_PARTITION }),
  });
  win.contentView.addChildView(view);
  const { width, height } = win.getContentBounds();
  view.setBounds({ x: 0, y: 0, width, height });
  await view.webContents.loadURL('aplos-panel://panel/panel.html');
  view.webContents.focus();
  const own = view.webContents.getOSProcessId() !== win.webContents.getOSProcessId();
  return {
    target: view.webContents,
    portOwner: view.webContents,
    clickRetry: () => view.webContents.executeJavaScript(CLICK_RETRY),
    process: own ? 'its own renderer' : "the core's renderer",
    extraTargets: [win.webContents],
    close: () => {
      win.contentView.removeChildView(view);
      view.webContents.close();
    },
  };
}

const OPENERS = { inside: openInside, frame: openFrame, view: openView };

async function connect(opened) {
  const { port1, port2 } = new MessageChannelMain();
  const core = createCore(port1, KEYS, COUNT);
  const ready = core.replies.wait('ready');
  const contents = [opened.target, ...(opened.extraTargets ?? [])];
  const release = contents.map(webContents => catchCoreKeys(webContents, core));
  opened.portOwner.postMessage('wall-port', null, [port2]);
  return { core, ready: await ready, release };
}

async function focus(win, opened) {
  if (win.isVisible() && process.platform === 'darwin') app.focus({ steal: true });
  if (win.isVisible()) win.focus();
  opened.target.focus();
  await opened.focus?.();
}

const jkFocusOk = jk => jk.focus === 40 && jk.handled.next === 120 && jk.handled.previous === 80;

// One window for every version: some sandboxed shells refuse a second window's renderer
// (tests/perf/timing-spike/RESULT.md), so versions navigate the same window in turn.
async function runMode(win, mode) {
  const opened = await OPENERS[mode](win);
  const { core, ready, release } = await connect(opened);
  const input = attachInput(opened.target);
  try {
    await focus(win, opened);
    const coreKeys = {
      ...(osInput() ?? electronInput(opened.target)),
      prepare: () => focus(win, opened),
    };
    const run = await drive(core, input, opened.clickRetry, coreKeys);
    return { mode, process: opened.process, ready, jkFocusOk: jkFocusOk(run.jk), ...run };
  } finally {
    input.detach();
    release.forEach(stop => stop());
    core.port.close();
    opened.close?.();
  }
}

function write(results) {
  const report = {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: `${process.platform} ${process.arch}`,
    packaged: app.isPackaged,
    conversations: COUNT,
    rounds: ROUNDS,
    date: new Date().toISOString(),
    results,
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  const md = table(results);
  fs.writeFileSync(path.join(outDir, 'table.md'), `${md}\n`);
  process.stdout.write(`${md}\n\nReport: ${path.join(outDir, 'report.json')}\n`);
}

// Each round starts with a different version, so warm-up and order do not favour one.
const rotate = (list, by) => list.map((_, index) => list[(index + by) % list.length]);

function combine(mode, runs) {
  const { process: where, ready } = runs[0];
  const coreKeysHow = runs[0].coreKeys.how;
  return { mode, process: where, ready, coreKeysHow, summary: summarise(runs), runs };
}

async function main() {
  registerProtocols();
  const win = newWindow();
  const runs = new Map(MODES.map(mode => [mode, []]));
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const mode of rotate(MODES, round)) runs.get(mode).push(await runMode(win, mode));
  }
  win.destroy();
  write(MODES.map(mode => combine(mode, runs.get(mode))));
}

app
  .whenReady()
  .then(main)
  .then(
    () => app.exit(0),
    error => {
      process.stderr.write(`${error.stack ?? error}\n`);
      app.exit(1);
    },
  );
