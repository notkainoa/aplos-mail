// Live Home: the panel, the real wall and the core over Home's feed, on a fake of the engine's record calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PanelRecord, PanelTheme } from '@aplos/contract/panels/protocol';
import type { ThreadAction } from '../../../src/renderer/data';
import type { PushedToast } from '../../../src/renderer/shell';
import { createHomePanel } from '../../../src/renderer/screens/home/panel/homePanel';
import { HOME_PANEL_MANIFEST } from '../../../src/renderer/screens/home/panel/homePanelManifest';
import { homeRows } from '../../../src/renderer/screens/home/panel/homeStore';
import { grantFor } from '../../../src/renderer/shell/panels/grant';
import { createPanelWall } from '../../../src/renderer/shell/panels/wall';
import { FAKE_KEYS } from '../panel/fakeHomeHost';
import { homeRecord, largeHome, sampleHome } from '../panel/homeFixtures';
import { createHomeFeed } from '../../../src/renderer/screens/home/live/homeFeed';
import { createFakeRecordApi } from './fakeRecordApi';
import type { CommandContext } from '../../../src/renderer/commands/types';
import { createHomeCore } from '../../../src/renderer/screens/home/live/homeCore';
import { createHomePanelCommands } from '../../../src/renderer/screens/home/live/homePanelCommands';

const theme: PanelTheme = {
  scheme: 'light',
  colors: Object.fromEntries(
    PAPER_COLOR_TOKENS.map(token => [token, 'currentcolor']),
  ) as PanelTheme['colors'],
};

function key(k: string) {
  return { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
}

async function settle() {
  for (let i = 0; i < 20; i += 1) await (i % 2 ? tick() : delay(0));
}

interface Acted {
  readonly id: string;
  readonly action: ThreadAction;
}

function start(seed = sampleHome(), refuse?: (action: ThreadAction) => boolean) {
  const port = createFakeRecordApi(seed);
  const feed = createHomeFeed(port, 0);
  port.onFrame(changed => feed.changed(changed));
  const acted: Acted[] = [];
  const opened: string[] = [];
  const handed: string[] = [];
  const toasts: PushedToast[] = [];
  const dismissed: string[] = [];
  const undone: string[] = [];
  const act = (id: string, action: ThreadAction) => {
    acted.push({ id, action });
    const opId = `op${acted.length}`;
    if (refuse?.(action)) return { opId, receipt: Promise.reject(new Error('offline')) };
    if (action.type === 'done' || action.type === 'trash') port.remove(id);
    return { opId, receipt: Promise.resolve({}) };
  };
  const core = createHomeCore({
    feed,
    act,
    push: toast => void toasts.push(toast),
    dismiss: id => void dismissed.push(id),
    undo: opId => void undone.push(opId),
    open: id => void opened.push(id),
    key: chord => void handed.push(chord),
    keys: () => FAKE_KEYS,
    theme: () => theme,
    density: () => 'comfortable',
  });
  let toPanel: (message: unknown) => void = () => {};
  const wall = createPanelWall({
    manifest: HOME_PANEL_MANIFEST,
    grant: grantFor(HOME_PANEL_MANIFEST)!,
    core,
    post: message => queueMicrotask(() => toPanel(structuredClone(message))),
  });
  const panel = createHomePanel(
    {
      post: message => void wall.receive(structuredClone(message)),
      listen: handler => {
        toPanel = handler;
      },
    },
    { render: () => {}, applyTheme: () => {} },
    { setTimer: () => {} },
  );
  const ids = () => homeRows(panel.store).map(row => row.record.conversationId);
  return { port, wall, panel, acted, opened, handed, ids, toasts, dismissed, undone };
}

test('live Home reads every section through the wall and keeps each record whole', async () => {
  const { port, panel, ids } = start();
  await settle();
  assert.deepEqual(ids(), ['c0', 'c1', 'c2', 'c3', 'c4', 'c6', 'c7']);
  assert.equal(port.pages.length, 1, 'one read of the feed fills every section');
  const shown = homeRows(panel.store).find(row => row.record.conversationId === 'c1')!.record;
  assert.deepEqual(
    shown,
    port.records.get('c1'),
    'job, section, treatment, short and why cross intact',
  );
});

test('10,000 conversations arrive in pages', async () => {
  const { port, ids } = start(largeHome(10_000));
  await settle();
  assert.equal(
    ids().length,
    [...port.records.values()].filter(r => r.treatment !== 'hidden').length,
  );
  assert.equal(port.pages.length, 10, 'the feed is read in pages of 1,000');
});

test('Home follows the home block’s order, and a section the owner added shows under its name', async () => {
  const { port, panel, ids } = start();
  await settle();
  port.order = ['updates', 'needsYou', 'newPeople', 'waitingOn'];
  const bill = {
    name: 'Bill Example',
    subject: 'Invoice',
    job: 'record',
    section: 'bigClients',
    treatment: 'line',
  } as const;
  port.write(homeRecord(bill, 50));
  await settle();
  assert.deepEqual(panel.store.order, [
    'updates',
    'needsYou',
    'newPeople',
    'waitingOn',
    'bigClients',
  ]);
  const rows = homeRows(panel.store);
  assert.equal(rows[0]!.section, 'updates');
  assert.equal(rows.at(-1)!.record.conversationId, 'c50');
  assert.ok(ids().includes('c50'));
});

test('a record the engine changes moves on Home', async () => {
  const { port, panel, ids } = start();
  await settle();
  const moved = { ...port.records.get('c0')!, section: 'updates', treatment: 'line' as const };
  port.write(moved);
  await settle();
  const row = homeRows(panel.store).find(r => r.record.conversationId === 'c0')!;
  assert.equal(row.section, 'updates');
  const fresh = {
    name: 'New Example',
    subject: 'Hello there',
    job: 'ask',
    section: 'needsYou',
    treatment: 'line',
  } as const;
  port.write(homeRecord(fresh, 99));
  await settle();
  assert.ok(ids().includes('c99'));
});

test('Done goes to the core, and a refusal brings the row back with Retry', async () => {
  const { panel, acted, ids, toasts, dismissed } = start(sampleHome(), () => true);
  await settle();
  panel.key(key('e'));
  assert.ok(!ids().includes('c0'), 'gone at once');
  await settle();
  assert.deepEqual(acted[0], { id: 'c0', action: { type: 'done' } });
  assert.equal(ids()[0], 'c0');
  assert.equal(panel.store.errors.get('c0'), 'Couldn’t mark it done.');
  assert.deepEqual(dismissed, [toasts[0]!.id], 'the refused change takes its toast with it');
});

test('Done is one Thread/act with a toast that names the sender, and its Undo undoes that operation', async () => {
  const { panel, acted, ids, toasts, undone, dismissed } = start();
  await settle();
  panel.key(key('e'));
  await settle();
  assert.deepEqual(acted, [{ id: 'c0', action: { type: 'done' } }]);
  assert.ok(!ids().includes('c0'), 'the engine took it off Home');
  assert.equal(toasts.length, 1);
  const toast = toasts[0]!;
  assert.equal(toast.id, 'op1', 'one operation, one toast');
  assert.match(toast.message, /^Done · /);
  assert.deepEqual(
    toast.actions?.map(a => a.id),
    ['undo'],
  );
  toast.onAction?.('undo');
  assert.deepEqual(undone, ['op1']);
  assert.deepEqual(dismissed, ['op1']);
});

test('marking read stays quiet: no toast', async () => {
  const { panel, acted, toasts } = start();
  await settle();
  panel.key(key('u'));
  await settle();
  assert.equal(acted[0]?.action.type, 'read');
  assert.equal(toasts.length, 0);
});

test('Return opens the reader through the core; keys Home lacks go to the core', async () => {
  const { panel, opened, handed } = start();
  await settle();
  panel.key(key('Enter'));
  panel.key(key('r'));
  await settle();
  assert.deepEqual(opened, ['c0']);
  assert.deepEqual(handed, ['r']);
});

test('shell commands forward navigation and triage into the Home panel when focus is outside the frame', () => {
  const sent: string[] = [];
  const opened: string[] = [];
  let ctx: { conversationId?: string; selectedIds?: readonly string[] } | null = null;
  const { handlers } = createHomePanelCommands({
    context: () => ctx,
    known: () => undefined,
    act: () => ({ opId: 'op1', receipt: Promise.resolve() }),
    push: () => {},
    dismiss: () => {},
    undo: () => {},
    open: id => void opened.push(id),
    forward: () => {},
    oneByOne: () => {},
    confirmation: () => null,
    setConfirmation: () => {},
    clearSelection: () => {},
    panelCommand: cmd => void sent.push(cmd),
    panelReady: () => true,
  });
  const cmdCtx: CommandContext = {
    stack: ['home', 'list'],
    target: null,
    selection: [],
    conditions: {},
    prefs: { singleKeyShortcuts: true, holdThresholdMs: 250, swapTriageArrows: false, keymap: {} },
    focus: 'none',
  };
  for (const id of ['list.down', 'list.up', 'mail.later', 'mail.done', 'mail.suggested'] as const) {
    assert.equal(handlers[id]?.when?.(cmdCtx), true, `${id} enabled when focus is in shell`);
    handlers[id]?.run(cmdCtx);
  }
  assert.deepEqual(sent, ['list.down', 'list.up', 'mail.later', 'mail.done', 'mail.suggested']);
  ctx = { conversationId: 'c0' };
  assert.equal(handlers['list.down']?.when?.(cmdCtx), false);
  assert.equal(handlers['mail.suggested']?.when?.(cmdCtx), true);
  handlers['mail.suggested']?.run(cmdCtx);
  assert.deepEqual(opened, ['c0']);
  assert.equal(sent.length, 5);
});

test('real PanelWall.command delivers bound list/mail commands and manifest commands to Home', async () => {
  const { wall, panel, acted, ids } = start();
  await settle();
  assert.equal(panel.store.focusId, 'c0');
  wall.command('list.down');
  await settle();
  assert.equal(panel.store.focusId, 'c1');
  wall.command('list.up');
  await settle();
  assert.equal(panel.store.focusId, 'c0');
  wall.command('nextSection');
  await settle();
  assert.equal(panel.store.focusId, 'c2', 'Updates first row');
  wall.command('mail.suggested');
  await settle();
  assert.ok(!ids().includes('c2'), 'Updates primary action marks c2 done through the real wall');
  assert.deepEqual(acted, [{ id: 'c2', action: { type: 'done' } }]);
  wall.command('mail.later');
  await settle();
  assert.equal(acted[1]?.action.type, 'later');
  // Undeclared / unbound commands remain blocked by the wall.
  const before = acted.length;
  wall.command('deleteEverything');
  await settle();
  assert.equal(acted.length, before);
});

test('per-email verified link, attachment, and calendar actions drive suggested Space behavior and palette labels', () => {
  const opened: { id: string; how: unknown }[] = [];
  const links: string[] = [];
  const base = sampleHome()[0]!;
  const linkRec: PanelRecord = {
    ...base,
    conversationId: 'c-link',
    section: 'updates',
    action: { kind: 'link', label: 'Open invite', url: 'https://invite.example/go' },
  };
  const attachRec: PanelRecord = {
    ...base,
    conversationId: 'c-attach',
    section: 'updates',
    action: { kind: 'attachment', label: 'Download attachment' },
  };
  const calRec: PanelRecord = {
    ...base,
    conversationId: 'c-cal',
    section: 'updates',
    action: { kind: 'calendar', label: 'Add to calendar' },
  };
  const byId = new Map<string, PanelRecord>([
    ['c-link', linkRec],
    ['c-attach', attachRec],
    ['c-cal', calRec],
  ]);
  let currentId: string | undefined = 'c-link';
  const { handlers } = createHomePanelCommands({
    context: () => (currentId ? { conversationId: currentId } : null),
    known: id => byId.get(id),
    act: () => ({ opId: 'noop', receipt: Promise.resolve() }),
    push: () => undefined,
    dismiss: () => undefined,
    undo: () => undefined,
    open: (id, how) => opened.push({ id, how }),
    openLink: url => links.push(url),
    forward: () => undefined,
    oneByOne: () => undefined,
    confirmation: () => null,
    setConfirmation: () => undefined,
    clearSelection: () => undefined,
  });
  const cmdCtx: CommandContext = {
    stack: ['home', 'list'],
    target: null,
    selection: [],
    conditions: {},
    prefs: { singleKeyShortcuts: true, holdThresholdMs: 250, swapTriageArrows: false, keymap: {} },
    focus: 'none',
  };
  assert.equal(handlers['mail.suggested']?.labelFor?.(cmdCtx), 'Open invite');
  handlers['mail.suggested']?.run(cmdCtx);
  assert.deepEqual(links, ['https://invite.example/go']);
  assert.deepEqual(opened, []);

  currentId = 'c-attach';
  assert.equal(handlers['mail.suggested']?.labelFor?.(cmdCtx), 'Download attachment');
  handlers['mail.suggested']?.run(cmdCtx);
  assert.deepEqual(opened, [{ id: 'c-attach', how: 'open' }]);

  currentId = 'c-cal';
  assert.equal(handlers['mail.suggested']?.labelFor?.(cmdCtx), 'Add to calendar');
  handlers['mail.suggested']?.run(cmdCtx);
  assert.deepEqual(opened, [
    { id: 'c-attach', how: 'open' },
    { id: 'c-cal', how: 'open' },
  ]);
});
