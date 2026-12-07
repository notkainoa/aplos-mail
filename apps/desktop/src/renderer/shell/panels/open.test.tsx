import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { wiredRegistry } from '../../commands/testing';
import { getScreen, setScreen } from '../store-route';
import { returnKeyOf } from '../store-return';
import { screenPlace } from '../nav';
import {
  checkInstalls,
  showPanelsForTest,
  syncPanelCommands,
  type InstalledPanel,
} from './installs';
import { attachPanelCommands, connectPanelCommands } from './PanelInstalls';
import { openCompose, COMPOSE_SCREEN } from '../store-compose';
import { PanelPlaces, panelItems } from './PanelPlaces';
import { minimisedEntries } from '../MinimisedNav';
import {
  loadablePanel,
  openPanel,
  panelGone,
  panelGreeted,
  panelScreen,
  runPanelCommand,
  shownPanel,
} from './open';
import type { PanelWall } from './wall';

// Fake panels a coding agent wrote: made-up names only.

const MANIFEST = {
  name: 'triage',
  title: 'Triage board',
  mail: 'all',
  depth: 'record',
  commands: [{ id: 'markSeen', label: 'Mark seen' }],
  irreversible: [],
};
const GRANT = { mail: 'all', depth: 'record', irreversible: [] };
const [ASKING] = checkInstalls({
  panels: [{ manifest: MANIFEST, source: 'user', grant: null, asksMore: false }],
});
const ADDED_INSTALLS = {
  panels: [{ manifest: MANIFEST, source: 'user', grant: GRANT, asksMore: false }],
} as const;
const ASKING_INSTALLS = {
  panels: [{ manifest: MANIFEST, source: 'user', grant: null, asksMore: false }],
} as const;
const [ADDED] = checkInstalls(ADDED_INSTALLS);
const [READER] = checkInstalls({
  panels: [
    {
      manifest: {
        name: 'reader',
        title: 'Reader',
        mail: 'all',
        depth: 'fullText',
        commands: [{ id: 'seeFull', label: 'See full email', contexts: ['reader'] }],
        irreversible: [],
      },
      source: 'default',
      grant: null,
      asksMore: false,
    },
  ],
});

function fakeWall(sent: string[]): PanelWall {
  return {
    receive: async () => undefined,
    command: id => sent.push(id),
    show: async () => undefined,
    theme: () => undefined,
    close: () => undefined,
  };
}

test('a panel has its own screen: no place is lit, and its return point is its own', () => {
  const screen = panelScreen(ADDED!);
  assert.deepEqual(screen, { label: 'Triage board', panel: 'triage' });
  assert.equal(shownPanel(screen), 'triage');
  assert.equal(shownPanel('home'), null);
  assert.equal(
    shownPanel({ label: 'Triage board' }),
    null,
    'a label of the same name is not the panel',
  );
  assert.equal(screenPlace(screen), null);
  assert.equal(returnKeyOf(screen), 'panel:triage');
  assert.equal(returnKeyOf({ label: 'Triage board' }), 'label:Triage board');
});

test('the sidebar lists a panel only once you added it, and lights the one showing', () => {
  assert.deepEqual(panelItems([ASKING!]), [], 'not before you add it');
  assert.deepEqual(panelItems([ADDED!]), [
    { id: 'triage', label: 'Triage board', icon: 'monitor' },
  ]);
  showPanelsForTest(ADDED_INSTALLS);
  const html = renderToStaticMarkup(
    <PanelPlaces screen={panelScreen(ADDED!)} onNavigate={() => undefined} />,
  );
  assert.match(html, /Panels/);
  assert.match(html, /Triage board/);
  showPanelsForTest(ASKING_INSTALLS);
  const none = renderToStaticMarkup(<PanelPlaces screen="home" onNavigate={() => undefined} />);
  assert.equal(none, '');
  showPanelsForTest({ panels: [] });
});

test('the reader opens only from a conversation: not from the sidebar, the minimised menu or bare from the palette', () => {
  assert.deepEqual(
    panelItems([ADDED!, READER!]).map(item => item.id),
    ['triage'],
  );
  assert.deepEqual(
    minimisedEntries({}, [READER!]).filter(entry => 'id' in entry && entry.id.startsWith('panel:')),
    [],
  );
  setScreen('home');
  runPanelCommand(READER!, 'seeFull');
  assert.equal(getScreen(), 'home', 'no blank reader screen');
  const sent: string[] = [];
  const wall = fakeWall(sent);
  panelGreeted('reader', wall);
  assert.deepEqual(sent, [], 'nothing waits for the next conversation');
  runPanelCommand(READER!, 'seeFull');
  assert.deepEqual(sent, ['seeFull'], 'a reader showing a conversation gets it');
  panelGone('reader', wall);
});

test('a revoked or vanished panel cannot be shown', () => {
  assert.equal(loadablePanel([ADDED!], 'triage'), ADDED);
  assert.equal(loadablePanel([ASKING!], 'triage'), undefined);
  assert.equal(loadablePanel([], 'triage'), undefined);
});

test('a palette command opens its panel, and reaches it once the panel says hello', () => {
  setScreen('home');
  const sent: string[] = [];
  runPanelCommand(ADDED!, 'markSeen');
  assert.deepEqual(getScreen(), panelScreen(ADDED!));
  assert.deepEqual(sent, []);
  const wall = fakeWall(sent);
  panelGreeted('triage', wall);
  assert.deepEqual(sent, ['markSeen'], 'the waiting command goes on hello');
  runPanelCommand(ADDED!, 'markSeen');
  assert.deepEqual(sent, ['markSeen', 'markSeen'], 'straight to a panel that is showing');
  panelGone('triage', wall);
  setScreen('home');
  openPanel(ADDED!);
  const again = fakeWall(sent);
  panelGreeted('triage', again);
  assert.equal(sent.length, 2, 'opening from the sidebar sends no command');
  panelGone('triage', again);
  setScreen('home');
});

test('the registry runs a panel command whether or not the panel is mounted, and drops it on revoke', () => {
  setScreen('home');
  const registry = wiredRegistry();
  const synced = syncPanelCommands(registry, [ADDED!], new Set());
  const detach = attachPanelCommands(registry, [ADDED!]);
  const entry = registry.get('triage.markSeen');
  assert.ok(entry?.handlers?.run);
  void entry.handlers.run({} as never);
  assert.equal(shownPanel(getScreen()), 'triage');
  detach();
  syncPanelCommands(registry, [] as InstalledPanel[], synced);
  assert.equal(registry.get('triage.markSeen'), undefined);
  setScreen('home');
});

const CLASHING = {
  ...ADDED!,
  manifest: {
    ...ADDED!.manifest,
    name: 'mail',
    title: 'compose',
    commands: [{ id: 'moveToLabel', label: 'Move it' }],
  },
} as InstalledPanel;

test('a panel whose command id is the core’s gets no commands, and the core’s command is left alone', () => {
  const registry = wiredRegistry();
  const builtIn = registry.get('mail.moveToLabel');
  assert.ok(builtIn);
  const { synced, detach } = connectPanelCommands(registry, [CLASHING], new Set());
  assert.equal(synced.has('mail'), false);
  assert.equal(registry.get('mail.moveToLabel')?.handlers, builtIn.handlers);
  detach();
});

test('a panel titled like a core screen is still a panel: New message leaves it for compose', () => {
  setScreen(panelScreen(CLASHING));
  openCompose();
  assert.deepEqual(getScreen(), COMPOSE_SCREEN);
  setScreen('home');
});
