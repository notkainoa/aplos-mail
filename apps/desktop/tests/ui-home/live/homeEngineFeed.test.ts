/**
 * Regression tests for the mounted Home panel (PR #707):
 * 1. Done, Later and Undo against the real engine feed, including unmounting and reopening Home.
 * 2. Shell-host integration for forwarded shortcuts (`R`, `⇧R`, `Space`, `F`, `S`) executing on the focused conversation.
 * 3. Multi-select `#` bulk Trash opening confirmation, canceling with zero writes, and confirming fixed target IDs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@aplos/contract/client';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import {
  createEngine,
  laneExtensions,
  STATE_COALESCE_MS,
} from '../../../../../packages/engine/src/index';
import type { RecordWrite } from '../../../../../packages/engine/src/ai/record';
import { fakeClock } from '../../../../../packages/engine/src/clock/module';
import { createLogger } from '../../../../../packages/engine/src/diag/log';
import { openStore, type StorePort } from '../../../../../packages/engine/src/store';
import {
  ACCOUNT,
  T0,
  accountWrite,
  folderWrites,
  msg,
} from '../../../../../packages/engine/tests/store/helpers';
import { openSqlite } from '../../../src/host/sqlite';
import { createAppRegistry, type CommandContext } from '../../../src/renderer/commands';
import type { ThreadAction } from '../../../src/renderer/data';
import type { PushedToast } from '../../../src/renderer/shell';
import { dispatchShellKey, type ShellKeyState } from '../../../src/renderer/shell/keys-dispatch';
import { shellRegistryFor } from '../../../src/renderer/shell/ShellRegistry';
import { grantFor } from '../../../src/renderer/shell/panels/grant';
import { createPanelWall, type PanelKeyContext } from '../../../src/renderer/shell/panels/wall';
import { canFocusHomeFrame, homeKeysOf } from '../../../src/renderer/screens/home/HomePanelHost';
import {
  NUDGE,
  REPLY,
  REPLY_ALL,
  type OpenHow,
} from '../../../src/renderer/screens/home/homeActions';
import { createHomeCore } from '../../../src/renderer/screens/home/live/homeCore';
import { createHomeFeed } from '../../../src/renderer/screens/home/live/homeFeed';
import { createHomePanelCommands } from '../../../src/renderer/screens/home/live/homePanelCommands';
import {
  followRecords,
  recordCallsFrom,
} from '../../../src/renderer/screens/home/live/recordCalls';
import { createHomePanel } from '../../../src/renderer/screens/home/panel/homePanel';
import { HOME_PANEL_MANIFEST } from '../../../src/renderer/screens/home/panel/homePanelManifest';
import { homeRows } from '../../../src/renderer/screens/home/panel/homeStore';
import type { Confirmation } from '../../../src/renderer/screens/lists/listActions';
import { keyInitOf } from '../../../src/renderer/screens/reader/ReaderPanelHost';
import { sampleHome } from '../panel/homeFixtures';
import { createFakeRecordApi } from './fakeRecordApi';

const theme: PanelTheme = {
  scheme: 'light',
  colors: Object.fromEntries(
    PAPER_COLOR_TOKENS.map(token => [token, 'currentcolor']),
  ) as PanelTheme['colors'],
};

function keyInput(
  k: string,
  extra: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {},
) {
  return { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra };
}

async function settle() {
  for (let i = 0; i < 24; i += 1) await (i % 2 ? tick() : delay(0));
}

const cid = (thread: string) => `${ACCOUNT}:${thread}`;

function seedMail(store: StorePort, entries: readonly [string, string][]) {
  store.commit({
    opId: 'seed-mail',
    origin: 'sync',
    writes: entries.map(([t], i) => msg(`m-${t}`, t, i + 1)),
  });
  const writes: RecordWrite[] = entries.map(([t, section]) => ({
    kind: 'record',
    accountId: ACCOUNT,
    remoteThreadId: t,
    decidedFrom: `m-${t}`,
    job: section === 'updates' ? 'update' : 'ask',
    section,
    treatment: 'full',
    short: `Summary for ${t}.`,
    why: `Placed ${t} in ${section}.`,
    sure: true,
    decidedBy: 'decisions',
    model: 'test-model',
  }));
  store.commit({ opId: 'seed-records', origin: 'system', writes });
}

async function realEngineWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'aplos-home-live-'));
  const clock = fakeClock(T0);
  const log = createLogger({ sink: { write: () => undefined }, salt: 's', clock });
  const store = openStore(openSqlite(join(dir, 'mail.db')), {
    now: () => clock.now(),
    extensions: laneExtensions(),
  });
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  const engine = await createEngine({ store, clock, log });
  const session = engine.connect();
  const client = createClient(session);
  return {
    clock,
    store,
    session,
    client,
    async cleanup() {
      session.close();
      await engine.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function mountOnRealEngine(world: Awaited<ReturnType<typeof realEngineWorld>>) {
  let opSeq = 0;
  const nextOpId = () => `home-op-${++opSeq}`;
  const toasts: PushedToast[] = [];
  const registry = createAppRegistry();
  const feed = createHomeFeed(
    recordCallsFrom({
      home: args => world.client.api.record.home(args),
      get: args => world.client.api.record.get(args),
      correct: args => world.client.api.record.correct({ opId: nextOpId(), ...args }),
      undo: args => world.client.api.record.undo({ opId: nextOpId(), ...args }),
    }),
    0,
  );
  const stopFollow = followRecords(feed, listener => {
    let named = false;
    return world.session.subscribe(frame => {
      if (frame.frame === 'Record/changed') {
        named = true;
        listener({ conversationIds: frame.conversationIds, accountIds: frame.accountIds });
        return;
      }
      if (frame.frame !== 'state' && frame.frame !== 'reset') return;
      const unnamed = frame.frame === 'reset' || (!named && 'Record' in frame.types);
      named = false;
      if (unnamed) listener({ conversationIds: [], accountIds: [], all: true });
    });
  });
  const core = createHomeCore({
    feed,
    act: (conversationId, action) => {
      const opId = nextOpId();
      return {
        opId,
        receipt: world.client.api.thread.act({ opId, ids: [conversationId], action }),
      };
    },
    push: toast => void toasts.push(toast),
    dismiss: () => {},
    undo: targetOpId => {
      void world.client.api.operation.undo({ opId: targetOpId, undoOpId: nextOpId() });
    },
    open: () => {},
    key: () => {},
    keys: () => homeKeysOf(registry),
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
  const unmount = () => {
    stopFollow();
    wall.close();
  };
  return { panel, toasts, ids, unmount };
}

test('real engine feed: Done and Later stay off Home after reopening, and Undo brings them back', async t => {
  const world = await realEngineWorld();
  t.after(() => world.cleanup());
  seedMail(world.store, [
    ['t1', 'needsYou'],
    ['t2', 'needsYou'],
    ['t3', 'updates'],
  ]);
  world.clock.advance(STATE_COALESCE_MS);

  const first = mountOnRealEngine(world);
  await settle();
  assert.deepEqual(first.ids(), [cid('t2'), cid('t1'), cid('t3')]);

  // Press E (Done) on t2, then L (Later) on t1.
  first.panel.key(keyInput('e'));
  await settle();
  world.clock.advance(STATE_COALESCE_MS);
  await settle();
  assert.deepEqual(first.ids(), [cid('t1'), cid('t3')], 't2 left Home');
  const doneToast = first.toasts.find(toast => toast.kind === 'done');
  assert.ok(doneToast, 'Done toast pushed');

  first.panel.key(keyInput('l'));
  await settle();
  world.clock.advance(STATE_COALESCE_MS);
  await settle();
  assert.deepEqual(first.ids(), [cid('t3')], 't1 left Home');
  const laterToast = first.toasts.find(toast => toast.kind === 'later');
  assert.ok(laterToast, 'Later toast pushed');

  // Unmount and reopen Home (as after visiting Done and returning to Home).
  first.unmount();
  const reopened = mountOnRealEngine(world);
  await settle();
  assert.deepEqual(
    reopened.ids(),
    [cid('t3')],
    'Done and Later mail do not reappear when Home is reopened',
  );

  // Undo Done on t2 -> live engine emits Record invalidation and Home reinserts t2.
  doneToast.onAction?.('undo');
  await settle();
  world.clock.advance(STATE_COALESCE_MS);
  await settle();
  assert.deepEqual(reopened.ids(), [cid('t2'), cid('t3')], 'Undo Done reinserts t2 live');

  // Undo Later on t1 -> live Home reinserts t1 too, and reopening Home keeps both.
  laterToast.onAction?.('undo');
  await settle();
  world.clock.advance(STATE_COALESCE_MS);
  await settle();
  assert.deepEqual(reopened.ids(), [cid('t2'), cid('t1'), cid('t3')], 'Undo Later reinserts t1');

  reopened.unmount();
  const afterUndo = mountOnRealEngine(world);
  await settle();
  assert.deepEqual(afterUndo.ids(), [cid('t2'), cid('t1'), cid('t3')]);
  afterUndo.unmount();
});

function createShellHostHarness(seed = sampleHome()) {
  const port = createFakeRecordApi(seed);
  const feed = createHomeFeed(port, 0);
  port.onFrame(() => feed.changed());
  const registry = createAppRegistry();
  const shell = shellRegistryFor(registry);

  const opened: { id: string; how: OpenHow }[] = [];
  const forwardedCompose: string[] = [];
  let oneByOneCount = 0;
  const acted: { ids: readonly string[]; action: ThreadAction }[] = [];
  const toasts: PushedToast[] = [];
  const dismissed: string[] = [];
  const undone: string[] = [];
  let confirmation: Confirmation | null = null;
  let forwarded: PanelKeyContext | null = null;

  const act = (ids: readonly string[], action: ThreadAction) => {
    acted.push({ ids: [...ids], action });
    const opId = `op-${acted.length}`;
    if (action.type === 'done' || action.type === 'later' || action.type === 'trash') {
      for (const id of ids) port.remove(id);
    }
    return { opId, receipt: Promise.resolve({}) };
  };

  let toPanel: (message: unknown) => void = () => {};
  const core = createHomeCore({
    feed,
    act: (conversationId, action) => act([conversationId], action),
    push: toast => void toasts.push(toast),
    dismiss: id => void dismissed.push(id),
    undo: opId => void undone.push(opId),
    open: id => void opened.push({ id, how: 'open' }),
    key: (chord, context) => {
      forwarded = context ?? null;
      try {
        const init = keyInitOf(chord);
        const state: ShellKeyState = {
          stack: confirmation ? ['global', 'list', 'home', 'dialog'] : ['global', 'list', 'home'],
          target: null,
          conditions: {},
        };
        dispatchShellKey(registry, state, {
          key: init.key ?? '',
          metaKey: init.metaKey === true,
          ctrlKey: init.ctrlKey === true,
          altKey: init.altKey === true,
          shiftKey: init.shiftKey === true,
          defaultPrevented: false,
          isComposing: false,
          target: null,
        } as unknown as KeyboardEvent);
      } finally {
        forwarded = null;
      }
    },
    keys: () => homeKeysOf(registry),
    theme: () => theme,
    density: () => 'comfortable',
  });

  const wall = createPanelWall({
    manifest: HOME_PANEL_MANIFEST,
    grant: grantFor(HOME_PANEL_MANIFEST)!,
    core,
    post: message => queueMicrotask(() => toPanel(structuredClone(message))),
  });

  const commands = createHomePanelCommands({
    context: () => forwarded,
    known: id => feed.known(id),
    act,
    push: toast => void toasts.push(toast),
    dismiss: id => void dismissed.push(id),
    undo: opId => void undone.push(opId),
    open: (id, how) => void opened.push({ id, how }),
    forward: id => void forwardedCompose.push(id),
    oneByOne: () => {
      oneByOneCount += 1;
    },
    confirmation: () => confirmation,
    setConfirmation: next => {
      confirmation = next;
    },
    clearSelection: () => wall.command('clearSelection'),
  });
  const detach = shell.register(commands.handlers);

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

  return {
    panel,
    commands,
    opened,
    forwardedCompose,
    acted,
    toasts,
    dismissed,
    undone,
    getOneByOneCount: () => oneByOneCount,
    getConfirmation: () => confirmation,
    ids: () => homeRows(panel.store).map(row => row.record.conversationId),
    cleanup: () => {
      detach();
      wall.close();
    },
  };
}

test('shell-host integration: R, Shift+R, F, S and Space execute on the focused Home conversation', async () => {
  const host = createShellHostHarness();
  try {
    await settle();
    // c0 is in needsYou (Space -> Reply), c2 is in updates (Space -> Done), c7 is in waitingOn (Space -> Nudge).
    assert.equal(host.panel.store.focusId, 'c0');

    host.panel.key(keyInput('r'));
    await settle();
    assert.deepEqual(host.opened.at(-1), { id: 'c0', how: REPLY });

    host.panel.key(keyInput('R', { shiftKey: true }));
    await settle();
    assert.deepEqual(host.opened.at(-1), { id: 'c0', how: REPLY_ALL });

    host.panel.key(keyInput('f'));
    await settle();
    assert.deepEqual(host.forwardedCompose, ['c0']);

    host.panel.key(keyInput('s'));
    await settle();
    assert.equal(host.getOneByOneCount(), 1);

    // Space on needsYou row runs suggested action -> Reply on c0.
    host.panel.key(keyInput(' '));
    await settle();
    assert.deepEqual(host.opened.at(-1), { id: 'c0', how: REPLY });

    // Move focus to c2 (updates): Space runs suggested action -> Done on c2.
    host.panel.key(keyInput('j'));
    host.panel.key(keyInput('j'));
    assert.equal(host.panel.store.focusId, 'c2');
    host.panel.key(keyInput(' '));
    await settle();
    assert.deepEqual(host.acted, [{ ids: ['c2'], action: { type: 'done' } }]);
    assert.ok(!host.ids().includes('c2'), 'c2 removed after Space Done');
    assert.match(host.toasts[0]?.message ?? '', /^Done · /);

    // Focus c7 (waitingOn): Space runs suggested action -> Nudge on c7.
    host.panel.focus('c7');
    host.panel.key(keyInput(' '));
    await settle();
    assert.deepEqual(host.opened.at(-1), { id: 'c7', how: NUDGE });
  } finally {
    host.cleanup();
  }
});

test('canFocusHomeFrame yields to text fields, overlays and the Ask dock', () => {
  const fakeEl = (opts: {
    tagName?: string;
    role?: string;
    inDock?: boolean;
    parent?: Element | null;
  }) =>
    ({
      tagName: opts.tagName ?? 'DIV',
      parentElement: opts.parent ?? null,
      getAttribute: (name: string) => (name === 'role' ? (opts.role ?? null) : null),
      closest: (selector: string) => (selector === '[data-kind="dock"]' && opts.inDock ? {} : null),
    }) as unknown as Element;

  assert.equal(canFocusHomeFrame(null, null), true);
  assert.equal(canFocusHomeFrame(null, fakeEl({ tagName: 'BUTTON' })), true);
  assert.equal(canFocusHomeFrame(null, fakeEl({ tagName: 'TEXTAREA' })), false);
  assert.equal(canFocusHomeFrame(null, fakeEl({ tagName: 'BUTTON', inDock: true })), false);
  const dialog = fakeEl({ role: 'dialog' });
  assert.equal(canFocusHomeFrame(null, fakeEl({ tagName: 'BUTTON', parent: dialog })), false);
});

test('bulk Trash confirmation: multi-select # asks first, Cancel writes nothing, Confirm trashes fixed target IDs', async () => {
  const host = createShellHostHarness();
  try {
    await settle();
    // Pick three rows (c0, c1, c2) with X and press #.
    host.panel.key(keyInput('x'));
    host.panel.key(keyInput('j'));
    host.panel.key(keyInput('x'));
    host.panel.key(keyInput('j'));
    host.panel.key(keyInput('x'));
    host.panel.key(keyInput('#', { shiftKey: true }));
    await settle();

    assert.deepEqual(host.getConfirmation(), {
      kind: 'trashPicked',
      ids: ['c0', 'c1', 'c2'],
      count: 3,
    });
    assert.equal(host.acted.length, 0, 'zero writes while confirmation is open');
    assert.deepEqual(host.ids().slice(0, 3), ['c0', 'c1', 'c2'], 'no rows removed before confirm');

    // Canceling sends zero writes and keeps the selection.
    host.commands.cancelTrash();
    await settle();
    assert.equal(host.getConfirmation(), null);
    assert.equal(host.acted.length, 0, 'cancel sends zero writes');
    assert.deepEqual([...host.panel.store.selected], ['c0', 'c1', 'c2']);

    // Press # again, then change panel selection while the confirmation is open.
    host.panel.key(keyInput('#', { shiftKey: true }));
    await settle();
    assert.deepEqual(host.getConfirmation()?.ids, ['c0', 'c1', 'c2']);
    host.panel.key(keyInput('j'));
    host.panel.key(keyInput('x'));
    assert.ok(host.panel.store.selected.has('c3'), 'panel selection changed while dialog open');

    // Confirming trashes the fixed IDs ['c0', 'c1', 'c2'], NOT 'c3'.
    host.commands.confirmTrash();
    await settle();
    assert.equal(host.getConfirmation(), null);
    assert.deepEqual(host.acted, [{ ids: ['c0', 'c1', 'c2'], action: { type: 'trash' } }]);
    assert.equal(host.toasts.find(t => t.kind === 'trash')?.message, 'Moved to Trash · 3 emails');
    assert.equal(host.panel.store.selected.size, 0, 'selection cleared after confirm');
    assert.ok(
      !host.ids().includes('c0') && !host.ids().includes('c1') && !host.ids().includes('c2'),
    );
    assert.ok(host.ids().includes('c3'), 'c3 was not in the fixed confirmation target');

    // Single-row # without selection still trashes immediately with no confirmation.
    host.panel.focus('c3');
    host.panel.key(keyInput('#', { shiftKey: true }));
    await settle();
    assert.equal(host.getConfirmation(), null, 'single-row Trash needs no confirmation');
    assert.deepEqual(host.acted.at(-1), { ids: ['c3'], action: { type: 'trash' } });
  } finally {
    host.cleanup();
  }
});

test('homePanelCommands hides forwarded mail commands when no key context is active and toasts refused mutations', async () => {
  const toasts: PushedToast[] = [];
  const dismissed: string[] = [];
  let ctx: PanelKeyContext | null = null;
  let pending: Confirmation | null = null;
  const sample = sampleHome();
  const updateRec = sample.find(r => r.section === 'updates')!;
  const commands = createHomePanelCommands({
    context: () => ctx,
    known: id => sample.find(r => r.conversationId === id),
    act: () => ({ opId: 'op-fail', receipt: Promise.reject(new Error('offline')) }),
    push: toast => void toasts.push(toast),
    dismiss: id => void dismissed.push(id),
    undo: () => undefined,
    open: () => undefined,
    forward: () => undefined,
    oneByOne: () => undefined,
    confirmation: () => pending,
    setConfirmation: next => {
      pending = next;
    },
    clearSelection: () => undefined,
  });

  const cmdCtx = {} as CommandContext;
  // Without a replaying forwarded key context, forwarded mail commands are inactive in ⌘K.
  assert.equal(commands.handlers['mail.reply']?.when?.(cmdCtx), false);
  assert.equal(commands.handlers['mail.replyAll']?.when?.(cmdCtx), false);
  assert.equal(commands.handlers['mail.dictateReply']?.when?.(cmdCtx), false);
  assert.equal(commands.handlers['mail.forward']?.when?.(cmdCtx), false);
  assert.equal(commands.handlers['mail.suggested']?.when?.(cmdCtx), false);
  assert.equal(commands.handlers['mail.trash']?.when?.(cmdCtx), false);
  assert.equal(commands.handlers['home.oneByOne']?.when, undefined);

  // Refused Space-Done dismisses the undo toast and pushes an error toast.
  ctx = { conversationId: updateRec.conversationId };
  assert.equal(commands.handlers['mail.suggested']?.when?.(cmdCtx), true);
  commands.handlers['mail.suggested']?.run(cmdCtx);
  await settle();
  assert.ok(dismissed.includes('op-fail'));
  assert.equal(toasts.at(-1)?.kind, 'error');
  assert.equal(toasts.at(-1)?.message, 'Couldn’t mark it done.');

  // Refused confirmed bulk Trash dismisses the undo toast and pushes an error toast.
  ctx = { selectedIds: [updateRec.conversationId] };
  assert.equal(commands.handlers['mail.trash']?.when?.(cmdCtx), true);
  commands.handlers['mail.trash']?.run(cmdCtx);
  commands.confirmTrash();
  await settle();
  assert.equal(toasts.at(-1)?.kind, 'error');
  assert.equal(toasts.at(-1)?.message, 'Couldn’t move it to Trash.');
});

test('panel wall suppresses open and forwarded key delivery after close while visible() is pending', async () => {
  const sample = sampleHome();
  const target = sample[0]!;
  let resolveRecord!: (value: typeof target | undefined) => void;
  const opened: string[] = [];
  const keyed: string[] = [];
  const wall = createPanelWall({
    manifest: HOME_PANEL_MANIFEST,
    grant: grantFor(HOME_PANEL_MANIFEST)!,
    core: {
      readSection: async () => ({ records: [] }),
      record: () =>
        new Promise(resolve => {
          resolveRecord = resolve;
        }),
      text: async () => [],
      keys: () => ({ bindings: [] }),
      theme: () => theme,
      density: () => 'comfortable',
      apply: async () => ({ ok: true }),
      open: id => void opened.push(id),
      key: chord => void keyed.push(chord),
      onChange: () => () => undefined,
    },
    post: () => undefined,
  });

  await wall.receive({ v: 1, type: 'hello', panel: HOME_PANEL_MANIFEST.name });
  const pendingKey = wall.receive({
    v: 1,
    type: 'key',
    chord: 'r',
    conversationId: target.conversationId,
  });
  wall.close();
  resolveRecord(target);
  await pendingKey;
  assert.deepEqual(keyed, []);
  assert.deepEqual(opened, []);
});
