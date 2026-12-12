// The story's stand-in for the core, until the real panel host lands on next: it runs the fake
// host, opens Home in a sandboxed frame with its own origin, hands it a MessagePort, and draws a
// plain Undo line above the frame the way the core will.
import '../../../../src/renderer/ui/generated/tokens.css';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { CoreToPanel, PanelAction, PanelTheme } from '@aplos/contract/panels/protocol';
import { PANEL_PORT_MESSAGE } from '../../../../src/renderer/shell/panels/frame';
import { createFakeHomeHost } from '../fakeHomeHost';
import { largeHome, sampleHome } from '../homeFixtures';

const params = new URLSearchParams(location.search);
const night = params.get('scheme') === 'night';
if (night) document.documentElement.dataset.theme = 'dark';

function readTheme(): PanelTheme {
  const style = getComputedStyle(document.documentElement);
  const colors = Object.fromEntries(
    PAPER_COLOR_TOKENS.map(token => [token, style.getPropertyValue(token).trim()]),
  );
  return { scheme: night ? 'night' : 'light', colors: colors as PanelTheme['colors'] };
}

function storyRecords() {
  const count = Number(params.get('n') ?? 0);
  if (count > 0) return largeHome(count);
  if (params.has('empty')) return [];
  // No AI: no record carries a short version, so rows and the letter show their subjects.
  if (params.has('noAi')) return sampleHome().map(record => ({ ...record, short: undefined }));
  return sampleHome();
}

/** `?arrive=ms`: two new conversations come in that long after Home asked for its first section. */
function scheduleArrivals(): void {
  const after = Number(params.get('arrive') ?? 0);
  if (after <= 0) return;
  const base = sampleHome()[0];
  setTimeout(() => {
    for (const [id, name] of [
      ['n1', 'Ines Duarte'],
      ['n2', 'Theo Marsh'],
    ]) {
      const record = {
        ...base,
        conversationId: id,
        headers: {
          ...base.headers,
          from: { name, address: `${id}@people.example` },
          date: Date.UTC(2027, 0, 1),
        },
      };
      host.records.set(id, record);
      host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record }] });
    }
  }, after);
}

function storyDensity(): 'roomy' | 'comfortable' | 'compact' {
  const density = params.get('density');
  return density === 'roomy' || density === 'compact' ? density : 'comfortable';
}

function refuseDone(action: PanelAction): string | null {
  if (action.op !== 'done') return null;
  return 'Gmail did not take it. Nothing changed.';
}

function refuseUpdates(section: string): string | null {
  if (section !== 'updates') return null;
  return 'Could not read Updates. Your mail is safe.';
}

const channel = new MessageChannel();
const delay = Number(params.get('delay') ?? 0);
const undoLine = document.getElementById('undo')!;

function deliver(message: CoreToPanel): void {
  if (message.type === 'confirmed') showUndo(message.id);
  if (delay > 0 && message.type === 'section') {
    setTimeout(() => channel.port1.postMessage(message), delay);
    return;
  }
  channel.port1.postMessage(message);
}

const subjects = new Map<string, string>();

function showUndo(op: string): void {
  const subject = subjects.get(op);
  if (!subject) return;
  undoLine.textContent = '';
  const text = document.createElement('span');
  text.textContent = `Done. ${subject}`;
  const keycap = document.createElement('kbd');
  keycap.textContent = 'Z';
  const undo = document.createElement('span');
  undo.append(keycap, ' Undo');
  undoLine.append(text, undo);
  undoLine.hidden = false;
}

const host = createFakeHomeHost(
  {
    records: storyRecords(),
    theme: readTheme(),
    density: storyDensity(),
    refuse: params.has('refuse') ? refuseDone : undefined,
    refuseRead: params.has('refuseRead') ? refuseUpdates : undefined,
  },
  deliver,
);

let arrivals = false;

channel.port1.onmessage = event => {
  const message = event.data;
  if (message?.type === 'readSection' && !arrivals) {
    arrivals = true;
    scheduleArrivals();
  }
  if (message?.type === 'propose' && message.action.op === 'done')
    subjects.set(
      message.id,
      host.records.get(message.action.conversationId)?.headers.subject ?? '',
    );
  if (message?.type === 'key' && message.chord === 'z') undoLine.hidden = true;
  host.receive(message);
};

const frame = document.getElementById('panel') as HTMLIFrameElement;
frame.addEventListener('load', () => {
  frame.contentWindow!.postMessage(PANEL_PORT_MESSAGE, '*', [channel.port2]);
});
frame.src = 'panel.html';
