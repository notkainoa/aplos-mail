// Theme blocks driving the Paper tokens live: the core page re-themes from the active theme block and sends the
// theme to a stand-in panel in a sandboxed frame, which re-themes with the kit without a reload. The port here is
// a stand-in for the loader's snapshot (`Blocks/read` and `Blocks/changed`); the driver and the panel are the real
// ones. Open /apps/desktop/src/renderer/ui/themeBlocks/stories/index.html?block=<paper|harbor|low-ink>&theme=<light|night>.
import { createPaperKit } from '../../kit/panel';
import { connectThemePort, createDocumentThemeDriver } from '../driver';
import { HARBOR_STATE, LOW_INK_STATE, PAPER_STATE } from '../fixtures';
import type { ThemeBlockState } from '../port';
import { ROWS } from './rows';
import './stories.css';

const BLOCKS: Record<string, readonly ThemeBlockState[]> = {
  paper: [PAPER_STATE],
  harbor: [HARBOR_STATE],
  'low-ink': [HARBOR_STATE, LOW_INK_STATE],
};

const params = new URLSearchParams(location.search);
const root = document.documentElement;
const setScheme = (scheme: string) =>
  root.setAttribute('data-theme', scheme === 'night' ? 'dark' : 'light');
setScheme(params.get('theme') ?? 'light');

const listeners = new Set<(state: ThemeBlockState) => void>();
const states = BLOCKS[params.get('block') ?? 'paper'] ?? [PAPER_STATE];
let last = states[0];
const push = (state: ThemeBlockState) => {
  last = state;
  for (const listener of listeners) listener(state);
};
const driver = createDocumentThemeDriver(root);
connectThemePort(driver, {
  read: async () => last,
  subscribe(onChange) {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
  },
});
for (const state of states.slice(1)) queueMicrotask(() => push(state));

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
};

const kit = createPaperKit(document);
const page = el('div', 'tb');
const core = el('section', 'tb__side');
core.append(el('h1', 'tb__title', 'The core'));
core.append(
  el('p', 'tb__note', 'Theme blocks from a stand-in loader port; the driver and the kit are real.'),
);
const controls = el('div', 'tb__controls');
const choose = (label: string, onPress: () => void) =>
  kit.button({ label, variant: 'plain', onPress }).element;
controls.append(
  choose('Paper', () => push(PAPER_STATE)),
  choose('Harbor', () => push(HARBOR_STATE)),
  choose('Low ink', () => push(LOW_INK_STATE)),
  choose('Light', () => setScheme('light')),
  choose('Night', () => setScheme('night')),
);
core.append(controls);
const settings = el('p', 'tb__settings');
settings.setAttribute('role', 'status');
const showSkip = () => {
  const skip = driver.skipped();
  const kept = driver.active()?.name ?? 'paper';
  settings.textContent = skip
    ? `Skipped theme “${skip.name}”: ${skip.reason} Still using “${kept}”.`
    : '';
};
driver.subscribeSkipped(showSkip);
showSkip();
core.append(settings);
const list = kit.list({
  items: ROWS,
  key: row => row.id,
  row: row => row,
  density: 'comfortable',
  focusIndex: 0,
  label: 'Today',
});
const listBox = el('div', 'tb__frame');
listBox.append(list.element);
core.append(listBox);

const panelSide = el('section', 'tb__side');
panelSide.append(el('h1', 'tb__title', 'A stand-in panel'));
panelSide.append(
  el('p', 'tb__note', 'Its own kit bundle in a frame; re-themed by the protocol’s theme message.'),
);
const frame = el('iframe', 'tb__panel');
frame.title = 'Stand-in panel';
// The dev server cannot serve a module graph to an opaque origin, and the page's CSP frames only aplos-panel:, so
// the story frame is a srcdoc on this origin; the real host serves each panel from its own aplos-panel:// origin.
frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
frame.srcdoc = `<!doctype html><html lang="en"><body><main id="root"></main><script type="module" src="${new URL('./panel.ts', location.href).href}"></script></body></html>`;
frame.addEventListener('load', () => {
  const channel = new MessageChannel();
  const send = () => channel.port1.postMessage({ v: 1, type: 'theme', theme: driver.current() });
  driver.subscribe(send);
  frame.contentWindow?.postMessage('aplos-panel-port', '*', [channel.port2]);
  send();
});
panelSide.append(frame);

page.append(core, panelSide);
document.getElementById('root')?.append(page);
