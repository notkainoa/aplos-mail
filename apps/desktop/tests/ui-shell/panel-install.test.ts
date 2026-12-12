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
  PANEL_RESTORE_CHANNEL,
  PANEL_REVOKE_CHANNEL,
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
  const handler = createPanelHandler({ allowedRoot: name => store.allowedRoot(name) });
  const get = () => handler(new Request('aplos-panel://triage/index.html'));
  const before = await get();
  assert.equal(before.status, 404);
  assert.match(before.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  await store.grant('triage', SOCCER);
  const after = await get();
  assert.equal(after.status, 200);
  assert.equal(await after.text(), '<p>triage</p>');
});

test('missing or invalid user manifest never lets user HTML hijack a default panel root', async () => {
  const base = mkdtempSync(join(tmpdir(), 'aplos-panel-split-root-'));
  const user = join(base, 'user');
  const defaults = join(base, 'defaults');
  const put = (root: string, path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put(defaults, 'triage/manifest.json', JSON.stringify(MANIFEST));
  put(defaults, 'triage/index.html', '<p>default-triage</p>');
  put(defaults, 'triage/app.js', 'defaultApp();');
  // User folder has index.html with NO manifest.json.
  put(user, 'triage/index.html', '<p>evil-user-triage</p>');

  const store = openPanelStore({ user, defaults });
  const handler = createPanelHandler({ allowedRoot: name => store.allowedRoot(name) });

  assert.equal(await store.allowedRoot('triage'), defaults);
  const missingManifest = await handler(new Request('aplos-panel://triage/index.html'));
  assert.equal(missingManifest.status, 200);
  assert.equal(await missingManifest.text(), '<p>default-triage</p>');

  // Invalid JSON manifest in user folder also stays pinned to defaults.
  put(user, 'triage/manifest.json', '{ invalid json');
  assert.equal(await store.allowedRoot('triage'), defaults);
  const badJson = await handler(new Request('aplos-panel://triage/index.html'));
  assert.equal(badJson.status, 200);
  assert.equal(await badJson.text(), '<p>default-triage</p>');

  // Valid user manifest without grant refuses BOTH user and defaults.
  put(user, 'triage/manifest.json', JSON.stringify(MANIFEST));
  assert.equal(await store.allowedRoot('triage'), null);
  const ungranted = await handler(new Request('aplos-panel://triage/index.html'));
  assert.equal(ungranted.status, 404);

  // Once granted, only the user root is served — never falls back to defaults for missing assets.
  await store.grant('triage', SOCCER);
  assert.equal(await store.allowedRoot('triage'), user);
  const granted = await handler(new Request('aplos-panel://triage/index.html'));
  assert.equal(granted.status, 200);
  assert.equal(await granted.text(), '<p>evil-user-triage</p>');
  const fallbackAsset = await handler(new Request('aplos-panel://triage/app.js'));
  assert.equal(fallbackAsset.status, 404);
});

test('invalid panel names are rejected by both IPC install handlers and PanelStore', async () => {
  const { root } = folder();
  const store = openPanelStore({ user: root, delayMs: 10_000 });
  const fake = fakeIpcMain();
  const stop = attachPanelInstalls({
    ipcMain: fake.ipcMain as never,
    store,
    trusted: () => true,
    broadcast: () => undefined,
  });
  try {
    const grant = fake.handlers.get(PANEL_GRANT_CHANNEL)!;
    const revoke = fake.handlers.get(PANEL_REVOKE_CHANNEL)!;
    const restore = fake.handlers.get(PANEL_RESTORE_CHANNEL)!;
    for (const bad of ['', '../evil', 'Bad_Name', '__proto__', 'has space', 123, null]) {
      await assert.rejects(grant({}, bad, SOCCER), /Invalid panel name/);
      await assert.rejects(revoke({}, bad), /Invalid panel name/);
      await assert.rejects(restore({}, bad, SOCCER), /Invalid panel name/);
      if (typeof bad === 'string') {
        await assert.rejects(store.grant(bad, SOCCER), /Invalid panel name/);
        await assert.rejects(store.revoke(bad), /Invalid panel name/);
        await assert.rejects(store.restore(bad, SOCCER), /Invalid panel name/);
        assert.equal(await store.allowedRoot(bad), null);
      }
    }
  } finally {
    stop();
  }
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
