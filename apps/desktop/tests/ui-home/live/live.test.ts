// Live Home: the panel, the real wall and the core over a fake of the record API (it has not landed on next yet).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PanelAction, PanelTheme } from '@aplos/contract/panels/protocol';
import { createHomePanel } from '../../../src/renderer/screens/home/panel/homePanel';
import { HOME_PANEL_MANIFEST } from '../../../src/renderer/screens/home/panel/homePanelManifest';
import { homeRows } from '../../../src/renderer/screens/home/panel/homeStore';
import { grantFor } from '../../../src/renderer/shell/panels/grant';
import { createPanelWall, type PanelAnswer } from '../../../src/renderer/shell/panels/wall';
import { FAKE_KEYS } from '../panel/fakeHomeHost';
import { homeRecord, largeHome, sampleHome } from '../panel/homeFixtures';
import { createFakeRecordPort } from './fakeRecordPort';
import { createLiveCore } from './liveCore';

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
  for (let i = 0; i < 20; i += 1) await tick();
}

function start(seed = sampleHome(), refuse?: (action: PanelAction) => string | null) {
  const port = createFakeRecordPort(seed);
  const acted: PanelAction[] = [];
  const opened: string[] = [];
  const handed: string[] = [];
  const act = async (action: PanelAction): Promise<PanelAnswer> => {
    acted.push(action);
    const reason = refuse?.(action);
    if (reason) return { ok: false, reason };
    if (action.op === 'done' || action.op === 'trash') port.remove(action.conversationId);
    return { ok: true };
  };
  const core = createLiveCore(port, {
    act,
    open: id => void opened.push(id),
    key: chord => void handed.push(chord),
    keys: FAKE_KEYS,
    theme,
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
  return { port, panel, acted, opened, handed, ids };
}

test('live Home reads every section through the wall and keeps each record whole', async () => {
  const { port, panel, ids } = start();
  await settle();
  assert.deepEqual(ids(), ['c0', 'c1', 'c2', 'c3', 'c4', 'c6', 'c7']);
  assert.deepEqual(
    [...new Set(port.reads.map(read => read.section))],
    ['needsYou', 'updates', 'newPeople', 'waitingOn'],
  );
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
  assert.ok(port.reads.every(read => read.limit <= 500));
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
  const { panel, acted, ids } = start(sampleHome(), () => 'Gmail is offline.');
  await settle();
  panel.key(key('e'));
  assert.ok(!ids().includes('c0'), 'gone at once');
  await settle();
  assert.deepEqual(acted[0], { op: 'done', conversationId: 'c0' });
  assert.equal(ids()[0], 'c0');
  assert.equal(panel.store.errors.get('c0'), 'Gmail is offline.');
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
