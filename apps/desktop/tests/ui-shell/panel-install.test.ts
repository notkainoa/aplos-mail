import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grantedPanelCommands, livePanelCommands } from '../../src/host/panels/commands';
import { attachPanelInstalls } from '../../src/host/panels/install';
import { createPanelHandler } from '../../src/host/panels/protocol';
import { GRANTS_FILE, openPanelStore } from '../../src/host/panels/store';
import {
  exposePanelInstalls,
  installsOf,
  PANEL_GRANT_CHANNEL,
  PANELS_CHANNEL,
  PANELS_LIST_CHANNEL,
  type PanelInstallBridge,
  type PanelInstalls,
} from '../../src/shared/panel-install';

// Installing a made-up panel a coding agent wrote into a temp data folder: nothing loads until you grant it.

const MANIFEST = {
  name: 'triage',
  title: 'Triage board',
  mail: ['soccer', 'shipping'],
  depth: 'record',
  commands: [{ id: 'markSeen', label: 'Mark seen' }],
  irreversible: [],
};
const SOCCER = { mail: ['soccer'], depth: 'record', irreversible: [] };

function folder(manifest: object = MANIFEST) {
  const root = join(mkdtempSync(join(tmpdir(), 'aplos-panel-install-')), 'panels');
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put('triage/index.html', '<p>triage</p>');
  put('triage/manifest.json', JSON.stringify(manifest));
  put('other/manifest.json', JSON.stringify({ ...MANIFEST, name: 'notOther' }));
  put('broken/manifest.json', '{ not json');
  return { root, put };
}

test('a panel an agent wrote is listed with no grant, and is not allowed until you grant it', async () => {
  const { root } = folder();
  const store = openPanelStore({ user: root });
  const [panel, ...rest] = await store.list();
  assert.deepEqual(rest, [], 'a manifest naming another panel, or broken JSON, is skipped');
  assert.equal(panel?.manifest.name, 'triage');
  assert.equal(panel?.grant, null);
  assert.equal(await store.allowed('triage'), false);
  await store.grant('triage', SOCCER);
  assert.equal(await store.allowed('triage'), true);
  assert.deepEqual((await store.list())[0]?.grant, SOCCER);
});

test('a grant is kept in the data folder, survives a restart, and Revoke forgets it', async () => {
  const { root } = folder();
  await openPanelStore({ user: root }).grant('triage', SOCCER);
  const kept = JSON.parse(readFileSync(join(root, GRANTS_FILE), 'utf8'));
  assert.deepEqual(kept.triage.grant, SOCCER);
  const later = openPanelStore({ user: root });
  assert.equal(await later.allowed('triage'), true);
  await later.revoke('triage');
  assert.equal(await openPanelStore({ user: root }).allowed('triage'), false);
});

test('a grant is never more than the manifest asks for', async () => {
  const { root } = folder();
  const store = openPanelStore({ user: root });
  for (const more of [
    { ...SOCCER, mail: 'all' },
    { ...SOCCER, mail: ['soccer', 'finance'] },
    { ...SOCCER, depth: 'fullText' },
    { ...SOCCER, irreversible: ['send'] },
    { mail: ['soccer'] },
  ])
    await assert.rejects(store.grant('triage', more));
  await assert.rejects(store.grant('missing', SOCCER));
  assert.equal(await store.allowed('triage'), false);
});

test('a manifest that later asks for more keeps the old grant and asks again', async () => {
  const { root, put } = folder();
  const store = openPanelStore({ user: root });
  await store.grant('triage', SOCCER);
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, depth: 'fullText' }));
  const [panel] = await store.list();
  assert.deepEqual(panel?.grant, SOCCER);
  assert.equal(panel?.asksMore, true);
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, mail: ['shipping'] }));
  assert.equal((await store.list())[0]?.grant, null, 'a grant wider than the new ask is dropped');
});

test('the panel handler serves a panel of yours only once you granted it', async () => {
  const { root } = folder();
  const store = openPanelStore({ user: root });
  const handler = createPanelHandler({ roots: () => [root], allowed: name => store.allowed(name) });
  const get = () => handler(new Request('aplos-panel://triage/index.html'));
  const before = await get();
  assert.equal(before.status, 404);
  assert.match(before.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  await store.grant('triage', SOCCER);
  const after = await get();
  assert.equal(after.status, 200);
  assert.equal(await after.text(), '<p>triage</p>');
});

test('only granted panels add commands to the keys check, as <panel>.<id>', async () => {
  const { root } = folder();
  const store = openPanelStore({ user: root });
  assert.deepEqual(await grantedPanelCommands(root), []);
  const live = livePanelCommands(root);
  await live.refresh();
  assert.equal(live.commands.has('triage.markSeen'), false);
  assert.equal(live.commands.has('mail.done'), true);
  await store.grant('triage', SOCCER);
  await live.refresh();
  assert.deepEqual(live.commands.get('triage.markSeen'), {
    id: 'triage.markSeen',
    label: 'Mark seen',
    contexts: ['global'],
  });
  await store.revoke('triage');
  await live.refresh();
  assert.equal(live.commands.has('triage.markSeen'), false);
});

test('Undo after Revoke puts back the grant and the old ask, so a request you did not answer is still asked', async () => {
  const { root, put } = folder();
  const store = openPanelStore({ user: root });
  await assert.rejects(store.restore('triage', SOCCER), /no grant/);
  await store.grant('triage', SOCCER);
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, depth: 'fullText' }));
  await store.revoke('triage');
  assert.equal(await store.allowed('triage'), false);
  await store.restore('triage', SOCCER);
  const [panel] = await store.list();
  assert.deepEqual(panel?.grant, SOCCER);
  assert.equal(panel?.asksMore, true, 'Undo does not answer the request for the full text');
  await assert.rejects(store.restore('triage', SOCCER), /no grant/, 'one Undo per Revoke');
  await store.revoke('triage');
  await store.grant('triage', { ...SOCCER, mail: ['soccer', 'shipping'] });
  await store.revoke('triage');
  await assert.rejects(
    store.restore('triage', SOCCER),
    /no grant/,
    'an older Undo never puts back a newer grant',
  );
  await store.restore('triage', { ...SOCCER, mail: ['soccer', 'shipping'] });
  await store.revoke('triage');
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, mail: ['shipping'] }));
  await assert.rejects(
    store.restore('triage', { ...SOCCER, mail: ['soccer', 'shipping'] }),
    /no grant/,
    'never a grant wider than the manifest asks now',
  );
  assert.equal(await store.allowed('triage'), false);
});

test('a grant that no longer fits its manifest adds no commands to the keys check', async () => {
  const { root, put } = folder();
  await openPanelStore({ user: root }).grant('triage', SOCCER);
  assert.equal((await grantedPanelCommands(root)).length, 1);
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, mail: ['shipping'] }));
  assert.deepEqual(await grantedPanelCommands(root), [], 'its sections changed');
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, mail: 'all', depth: 'fullText' }));
  assert.equal((await grantedPanelCommands(root)).length, 1, 'a wider ask still fits the grant');
  put('triage/manifest.json', JSON.stringify({ ...MANIFEST, irreversible: undefined }));
  assert.deepEqual(await grantedPanelCommands(root), [], 'a manifest main would refuse');
});

function fakeIpcMain() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  return {
    handlers,
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
  };
}

test("main answers only the app's own page, and tells every window when a grant changes", async () => {
  const { root } = folder();
  const fake = fakeIpcMain();
  const sent: PanelInstalls[] = [];
  const stop = attachPanelInstalls({
    ipcMain: fake.ipcMain as never,
    store: openPanelStore({ user: root, delayMs: 10_000 }),
    trusted: event => (event as unknown as { app: boolean }).app,
    broadcast: installs => sent.push(installs),
  });
  try {
    const list = fake.handlers.get(PANELS_LIST_CHANNEL)!;
    const grant = fake.handlers.get(PANEL_GRANT_CHANNEL)!;
    await assert.rejects(list({ app: false }), /Untrusted/);
    await assert.rejects(grant({ app: false }, 'triage', SOCCER), /Untrusted/);
    assert.equal(((await list({ app: true })) as PanelInstalls).panels[0]?.grant, null);
    const after = (await grant({ app: true }, 'triage', SOCCER)) as PanelInstalls;
    assert.deepEqual(after.panels[0]?.grant, SOCCER);
    assert.deepEqual(sent, [after]);
  } finally {
    stop();
  }
});

test('preload exposes five calls, and drops a message of the wrong shape', async () => {
  const exposed = new Map<string, unknown>();
  const listeners = new Map<string, (event: unknown, message: unknown) => void>();
  const invoked: unknown[][] = [];
  exposePanelInstalls({
    contextBridge: { exposeInMainWorld: (key, api) => void exposed.set(key, api) },
    ipcRenderer: {
      invoke: async (...args) => {
        invoked.push(args);
        return args[0] === PANELS_LIST_CHANNEL ? { panels: [] } : { panels: 'forged' };
      },
      on: (channel, listener) => listeners.set(channel, listener),
    },
  });
  assert.deepEqual([...exposed.keys()], ['aplosPanels']);
  const bridge = exposed.get('aplosPanels') as PanelInstallBridge;
  assert.deepEqual(Object.keys(bridge).sort(), ['grant', 'list', 'restore', 'revoke', 'subscribe']);
  assert.deepEqual(await bridge.list(), { panels: [] });
  await assert.rejects(bridge.grant('triage', SOCCER), /could not read/);
  assert.deepEqual(invoked.at(-1), [PANEL_GRANT_CHANNEL, 'triage', SOCCER]);
  const heard: PanelInstalls[] = [];
  const stop = bridge.subscribe(installs => heard.push(installs));
  const panel = { manifest: MANIFEST, source: 'user', grant: null, asksMore: false };
  listeners.get(PANELS_CHANNEL)?.({}, { panels: [panel] });
  listeners.get(PANELS_CHANNEL)?.({}, { panels: [{ ...panel, source: 'elsewhere' }] });
  listeners.get(PANELS_CHANNEL)?.({}, 'forged');
  stop();
  listeners.get(PANELS_CHANNEL)?.({}, { panels: [panel] });
  assert.deepEqual(heard, [{ panels: [panel] }]);
  assert.equal(installsOf({ panels: [{ ...panel, asksMore: 'yes' }] }), null);
});
