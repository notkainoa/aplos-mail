// Home as a panel, against the fake host (the real panel host has not landed on next yet).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type { PanelAction, PanelTheme } from '@aplos/contract/panels/protocol';
import {
  createHomePanel,
  LOADING_GRACE_MS,
  type HomeViewState,
} from '../../../src/renderer/screens/home/panel/homePanel';
import { HOME_PANEL_MANIFEST } from '../../../src/renderer/screens/home/panel/homePanelManifest';
import { buildLayout, type HomeMetrics } from '../../../src/renderer/screens/home/panel/homeLayout';
import { homeRows } from '../../../src/renderer/screens/home/panel/homeStore';
import { largeHome, sampleHome } from './homeFixtures';
import { linkFakeHost } from './fakeLink';

const theme: PanelTheme = {
  scheme: 'light',
  colors: Object.fromEntries(
    PAPER_COLOR_TOKENS.map(token => [token, 'currentcolor']),
  ) as PanelTheme['colors'],
};
const metrics: HomeMetrics = {
  row: 40,
  header: 32,
  briefShort: 32,
  fact: 20,
  briefEnd: 12,
  notice: 40,
  letter: 192,
  letterFit: 160,
};

function key(
  k: string,
  extra: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {},
) {
  return { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra };
}

function start(
  options: {
    records?: ReturnType<typeof sampleHome>;
    refuse?: (action: PanelAction) => string | null;
  } = {},
) {
  const link = linkFakeHost({
    records: options.records ?? sampleHome(),
    theme,
    refuse: options.refuse,
  });
  const renders: HomeViewState[] = [];
  const timers: (() => void)[] = [];
  const panel = createHomePanel(
    link.port,
    { render: state => void renders.push(state), applyTheme: () => {} },
    { setTimer: run => void timers.push(run) },
  );
  link.flush();
  const last = () => renders[renders.length - 1];
  const press = (k: string, extra?: Parameters<typeof key>[1]) => panel.key(key(k, extra));
  const ids = () => homeRows(panel.store).map(row => row.record.conversationId);
  const focus = () => panel.store.focusId;
  return { link, panel, renders, timers, last, press, ids, focus };
}

test("Home's manifest asks for all mail, record only, and nothing it can't undo", () => {
  assert.deepEqual(PanelManifest.parse(HOME_PANEL_MANIFEST), HOME_PANEL_MANIFEST);
  assert.equal(HOME_PANEL_MANIFEST.mail, 'all');
  assert.equal(HOME_PANEL_MANIFEST.depth, 'record');
  assert.deepEqual(HOME_PANEL_MANIFEST.irreversible, []);
});

test('sections come in home order and hidden conversations never show', () => {
  const { panel, ids, last } = start();
  assert.equal(last().phase, 'ready');
  const layout = buildLayout(panel.store, metrics);
  const headers = layout.items
    .filter(item => item.kind === 'header')
    .map(item => item.kind === 'header' && item.label);
  assert.deepEqual(headers, ['Needs you', 'Updates', 'New people', 'Waiting on']);
  assert.deepEqual(ids(), ['c0', 'c1', 'c2', 'c3', 'c4', 'c6', 'c7']);
  assert.ok(!ids().includes('c5'), 'the hidden one');
});

test('a brief is taller by its short line and its facts; line and full are one row', () => {
  const { panel } = start();
  const layout = buildLayout(panel.store, metrics);
  const height = (id: string) => {
    const i = layout.items.findIndex(item => item.key === id);
    return layout.offsets[i + 1] - layout.offsets[i];
  };
  assert.equal(height('c0'), 40, 'full');
  assert.equal(height('c3'), 40, 'line');
  assert.equal(height('c1'), 40 + 32 + 2 * 20 + 12, 'brief with two facts');
  assert.equal(height('c2'), 40 + 32 + 3 * 20 + 12, 'brief with three facts');
});

test('Home reads through the protocol only: sections, record depth, never text or a conversation', () => {
  const { link } = start({ records: largeHome(1_200) });
  const types = new Set(link.host.received.map(message => message.type));
  assert.deepEqual([...types].sort(), ['hello', 'readSection']);
  const updates = link.host.received.filter(
    m => m.type === 'readSection' && m.section === 'updates',
  );
  assert.ok(updates.length > 1, 'large sections are read a page at a time');
});

test('J/K and the arrows move; Tab and ⇧Tab jump sections', () => {
  const { press, focus } = start();
  assert.equal(focus(), 'c0');
  press('j');
  press('ArrowDown');
  assert.equal(focus(), 'c2');
  press('k');
  assert.equal(focus(), 'c1');
  press('Tab');
  assert.equal(focus(), 'c2', 'first row of Updates');
  press('Tab');
  press('Tab');
  assert.equal(focus(), 'c7', 'Waiting on');
  press('Tab', { shiftKey: true });
  assert.equal(focus(), 'c6');
});

test('E is Done at once, before the core answers, and the cursor takes the next row', () => {
  const { link, press, ids, focus, last } = start();
  press('e');
  assert.ok(!ids().includes('c0'), 'gone before any reply');
  assert.equal(focus(), 'c1');
  link.flush();
  const proposal = link.host.received.find(message => message.type === 'propose');
  assert.deepEqual(proposal?.type === 'propose' && proposal.action, {
    op: 'done',
    conversationId: 'c0',
  });
  assert.ok(!link.host.records.has('c0'), 'the core confirmed it');
  assert.equal(last().handled, 1);
});

test('ten E presses in a row each land, with no key dropped', () => {
  const { link, press, ids } = start({ records: largeHome(200) });
  for (let i = 0; i < 10; i += 1) press('e');
  link.flush();
  assert.equal(ids().length, 200 - 25 - 10);
  assert.equal(link.host.received.filter(m => m.type === 'propose').length, 10);
});

test('Z goes to the core as Undo, and the conversation comes back where it was', () => {
  const { link, press, ids, last } = start();
  press('e');
  link.flush();
  press('z');
  link.flush();
  assert.equal(ids()[0], 'c0');
  assert.equal(last().handled, 0);
});

test('a refusal puts the row back with its reason, and Retry proposes it again', () => {
  let refusing = true;
  const { link, panel, press, ids, focus } = start({
    refuse: () => (refusing ? 'Gmail is offline. Nothing changed.' : null),
  });
  press('j');
  press('e');
  assert.ok(!ids().includes('c1'));
  link.flush();
  assert.equal(ids()[1], 'c1', 'back in its place');
  assert.equal(focus(), 'c1');
  assert.equal(panel.store.errors.get('c1'), 'Gmail is offline. Nothing changed.');
  refusing = false;
  panel.retry('c1');
  assert.ok(!ids().includes('c1'), 'Retry is optimistic too');
  link.flush();
  const proposals = link.host.received.flatMap(m => (m.type === 'propose' ? [m.id] : []));
  assert.equal(proposals.length, 2);
  assert.equal(proposals[0], proposals[1], 'Retry sends the same id');
  assert.ok(!link.host.records.has('c1'));
  assert.equal(panel.store.errors.size, 0);
});

test('L, # and U propose later, trash and read; ⌥↑ / ⌥↓ step lanes', () => {
  const { link, press, ids } = start();
  press('l');
  press('#');
  press('u');
  link.flush();
  const ops = link.host.received.flatMap(m => (m.type === 'propose' ? [m.action.op] : []));
  assert.deepEqual(ops, ['later', 'trash', 'read']);
  assert.ok(!ids().includes('c0') && !ids().includes('c1'));
  assert.equal(link.host.records.get('c2')?.headers.unread, false);
  press('ArrowDown', { altKey: true });
  link.flush();
  assert.equal(link.host.records.get('c2')?.section, 'newPeople');
  assert.equal(ids()[ids().indexOf('c2') - 1], 'c4', 'it moved to the top of New people');
});

test('X, ⇧X and ⌘A select; E then applies to the selection', () => {
  const { link, press, ids } = start();
  press('x');
  press('j');
  press('j');
  press('x', { shiftKey: true });
  press('e');
  link.flush();
  assert.deepEqual(ids(), ['c3', 'c4', 'c6', 'c7']);
  press('a', { metaKey: true });
  press('e');
  link.flush();
  assert.deepEqual(ids(), []);
});

test('Return and O open; I shows why; keys Home does not run go to the core', () => {
  const { link, press, last } = start();
  press('Enter');
  link.flush();
  assert.deepEqual(link.host.received.at(-1), { v: 1, type: 'open', conversationId: 'c0' });
  press('i');
  assert.equal(last().why?.conversationId, 'c0');
  press('j');
  assert.equal(last().why, null, 'the next key clears it');
  for (const k of ['r', ' ', 'd', 'b', 's', '.', 'f']) press(k);
  press('r', { shiftKey: true });
  link.flush();
  const chords = link.host.received.flatMap(m => (m.type === 'key' ? [m.chord] : []));
  assert.deepEqual(chords, ['r', 'Space', 'd', 'b', 's', '.', 'f', 'shift+r']);
});

test('Esc and ⌘K are the core’s: Home neither runs nor forwards them', () => {
  const { link, panel, press } = start();
  const before = link.host.received.length;
  assert.equal(press('Escape'), false);
  assert.equal(press('k', { metaKey: true }), false);
  assert.equal(panel.key({ ...key('j'), isComposing: true }), false, 'IME composition');
  assert.equal(link.host.received.length, before);
});

test('the loading line waits out its grace period and goes once every section is read', () => {
  const { timers, renders, last } = start();
  assert.equal(timers.length, 1);
  assert.ok(
    renders.every(state => !state.showLoading),
    'a quick local read shows no loading line',
  );
  timers[0]();
  assert.equal(last().showLoading, false, 'already ready');
  assert.equal(LOADING_GRACE_MS, 150);
});

test('a cleared Home is empty, and says how many were handled', () => {
  const { link, press, last } = start();
  for (let i = 0; i < 7; i += 1) press('e');
  link.flush();
  assert.equal(homeRows(last().store).length, 0);
  assert.equal(last().handled, 7);
});

test('changes from elsewhere land without moving the cursor off its conversation', () => {
  const { link, panel, focus, ids } = start();
  panel.focus('c1');
  const record = {
    ...sampleHome()[0],
    conversationId: 'c99',
    headers: { ...sampleHome()[0].headers, date: Date.UTC(2027, 0, 1) },
  };
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record }] });
  link.flush();
  assert.equal(ids()[0], 'c99');
  assert.equal(focus(), 'c1');
  link.host.send({
    v: 1,
    type: 'changed',
    changes: [{ change: 'moved', record: { ...record, treatment: 'hidden' } }],
  });
  link.flush();
  assert.ok(!ids().includes('c99'), 'a move to hidden takes it off Home');
});

test('Space on a refused row is Retry', () => {
  let refusing = true;
  const { link, press, ids } = start({ refuse: () => (refusing ? 'Offline.' : null) });
  press('e');
  link.flush();
  assert.equal(ids()[0], 'c0');
  refusing = false;
  press(' ');
  link.flush();
  assert.ok(!ids().includes('c0'));
  assert.ok(!link.host.received.some(m => m.type === 'key'), 'Space did not go to the core');
});

test('refused Done on neighbours, answered in any order, keeps the order', () => {
  const { link, panel, press, ids } = start({ refuse: () => 'Offline.' });
  const before = ids();
  press('e');
  press('e');
  press('e');
  link.flush();
  assert.deepEqual(ids(), before);
  assert.equal(panel.store.errors.size, 3);
});

test('a refused lane step puts the row back where it stood', () => {
  const { link, press, ids } = start({ refuse: () => 'Offline.' });
  press('j');
  const before = ids();
  press('ArrowDown', { altKey: true });
  link.flush();
  assert.deepEqual(ids(), before);
});

test('⇧X on an empty Home does nothing', () => {
  const { press, ids } = start({ records: [] });
  assert.equal(ids().length, 0);
  assert.doesNotThrow(() => press('x', { shiftKey: true }));
});

test('Retry of a refused mark-read replays mark-read, even on a row that was already read', () => {
  let refusing = true;
  const { link, panel, press } = start({ refuse: () => (refusing ? 'Offline.' : null) });
  press('a', { metaKey: true });
  press('u');
  link.flush();
  const first = link.host.received.flatMap(m => (m.type === 'propose' ? [m] : []));
  const read = first.find(
    m =>
      m.action.op === 'read' &&
      link.host.records.get(m.action.conversationId)?.headers.unread === false,
  );
  assert.ok(read && read.action.op === 'read');
  refusing = false;
  panel.retry(read.action.conversationId);
  link.flush();
  const again = link.host.received.flatMap(m => (m.type === 'propose' ? [m] : [])).at(-1);
  assert.deepEqual(again, read);
});

test('a confirmed Done leaves the layout as it was', () => {
  const { link, panel, press } = start();
  press('e');
  const version = panel.store.version;
  link.flush();
  assert.equal(panel.store.version, version);
});

test('keys pressed before init arrives are queued and replayed once init lands', () => {
  const link = linkFakeHost({ records: sampleHome(), theme });
  const panel = createHomePanel(
    link.port,
    { render: () => {}, applyTheme: () => {} },
    { setTimer: () => {} },
  );
  // Before flushing hello -> init, the panel is still starting: reserved keys and IME stay unhandled, real keys queue.
  assert.equal(panel.key(key('Escape')), false);
  assert.equal(panel.key(key('k', { metaKey: true })), false);
  assert.equal(panel.key({ ...key('a'), isComposing: true }), false);
  assert.equal(panel.key(key('a')), true);
  assert.deepEqual(
    link.host.received.filter(m => m.type === 'key'),
    [],
    'not forwarded until init arrives',
  );
  link.flush();
  const forwarded = link.host.received.flatMap(m => (m.type === 'key' ? [m.chord] : []));
  assert.deepEqual(forwarded, ['a']);
});
