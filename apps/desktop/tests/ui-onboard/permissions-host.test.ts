// S6f: the Voice and permissions step (DESIGN 7.11 step 4) against the real engine and main's permission methods
// (main/permissions.ts) on the fake port test mode uses, with a synthetic .example account. Each yes asks
// the OS once, for that row only; Skip and Esc ask nothing and write nothing; the microphone row says Voice needs a
// speech key until the AI step has one.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { createAiHost } from '../../src/host/ai/index';
import { fakePermissions, permissionMethod } from '../../src/main/permissions';
import { legacyNames, v1Result } from '../../src/shared/desktop-v1';
import {
  initialFlow,
  reduceFlow,
  type FlowEvent,
  type FlowState,
} from '../../src/renderer/onboarding/flow';
import {
  answerYes,
  initialPermissions,
  microphoneDetail,
  PERMISSIONS_COPY,
  permissionsPortsFrom,
  readRows,
  reducePermissions,
  speechKeyOf,
  type PermissionsApi,
  type PermissionsState,
} from '../../src/renderer/onboarding/steps/permissions.model';
import { createLogger } from '../../../../packages/engine/src/diag/log';
import { createEngine, laneExtensions } from '../../../../packages/engine/src/index';
import { openStore } from '../../../../packages/engine/src/store';
import { manualClock, silentDeadlines } from '../../../../packages/engine/tests/runtime.helpers';
import {
  ACCOUNT,
  accountWrite,
  folderWrites,
  tempDb,
} from '../../../../packages/engine/tests/store/helpers';

/** Made up: the shape of a Groq key, never a real one. */
const FAKE_KEY = 'gsk_madeUpPermissionsTestKey00000000000000000000000';

const toPermissions: FlowEvent[] = [
  { type: 'next' },
  { type: 'connectStarted', connectId: 'c1' },
  { type: 'connectResolved', connectId: 'c1', outcome: 'connected', accountId: ACCOUNT },
  { type: 'next' },
  { type: 'next' },
];

function walk(state: FlowState, events: readonly FlowEvent[]): FlowState {
  return events.reduce((s, event) => reduceFlow(s, event).state, state);
}

/** The engine (settings, audit, the provider table) plus main's permission methods on the fake port. */
async function firstRun(t: TestContext, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aplos-permissions-'));
  const offline = (async () => {
    throw new TypeError('offline');
  }) as typeof fetch;
  const file = tempDb();
  const clock = manualClock();
  const store = openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const log = createLogger({ sink: { write: () => {} }, salt: 'permissions', clock });
  const engine = await createEngine({
    store,
    clock,
    log,
    ports: {
      deadlines: silentDeadlines(),
      aiTransport: createAiHost({ fetch: offline, env, vaultPath: join(dir, 'ai-keys.json') }),
    },
  });
  store.commit({ opId: 'sync', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  t.after(async () => {
    await engine.close();
    store.close();
    file.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const session = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    session.call(method, args) as Promise<Output<M>>;
  let op = 0;
  const os = fakePermissions();
  const opened: unknown[] = [];
  /** What `aplos:invoke` does with a v1 desktop method: the handler by its legacy name, then the v1 shape. */
  const main = async (method: string, args: Record<string, unknown>) => {
    if (method === 'System/openSettings') {
      opened.push(args['pane']);
      return { ok: true };
    }
    const answer = await permissionMethod(os, legacyNames[method] ?? method, args);
    assert.notEqual(answer, undefined, `main answers ${method}`);
    return v1Result(method, answer);
  };
  const data = {
    system: {
      microphone: args => main('System/microphone', { ...args }),
      notifications: () => main('System/notifications', {}),
      login: args => main('System/login', { ...args }),
      openSettings: args => main('System/openSettings', { ...args }),
    },
    notification: { test: () => main('Notification/test', {}) },
    ai: { providers: () => call('Ai/providers', {}) },
    settings: { set: args => call('Settings/set', { ...args, opId: `onb-${(op += 1)}` }) },
  } as PermissionsApi;
  const ports = permissionsPortsFrom(data);
  const auditCount = () =>
    store.read(q => q.get<{ n: number }>('SELECT count(*) AS n FROM audit_log')!.n);
  return { call, os, opened, ports, auditCount };
}

async function shown(app: Awaited<ReturnType<typeof firstRun>>): Promise<PermissionsState> {
  return reducePermissions(initialPermissions(), await readRows(app.ports));
}

test('each yes asks the OS once, for its own row only; open at login shows in Settings too', async t => {
  const app = await firstRun(t);
  let flow = walk(initialFlow(), toPermissions);
  assert.equal(flow.step, 'permissions');
  const settings = await app.call('Settings/get', {});
  const audits = app.auditCount();

  let state = await shown(app);
  assert.deepEqual(state, {
    microphone: 'notDetermined',
    notifications: 'notDetermined',
    openAtLogin: false,
    asking: {},
    touched: {},
    errors: {},
  });
  assert.deepEqual(app.os.asked, [], 'drawing the step asks nothing');

  state = reducePermissions(state, await answerYes(app.ports, 'microphone'));
  assert.equal(state.microphone, 'granted');
  assert.deepEqual(app.os.asked, ['microphone']);

  state = reducePermissions(state, await answerYes(app.ports, 'notifications'));
  assert.equal(state.notifications, 'granted');
  assert.deepEqual(app.os.asked, ['microphone', 'notification:Aplos Mail']);

  assert.deepEqual(await app.call('Settings/get', {}), settings, 'macOS holds these, not settings');
  assert.equal(app.auditCount(), audits);

  state = reducePermissions(state, await answerYes(app.ports, 'login', true));
  assert.equal(state.openAtLogin, true);
  assert.deepEqual(app.os.asked, ['microphone', 'notification:Aplos Mail', 'login:true']);
  assert.deepEqual(await app.ports.login({}), { enabled: true }, 'main keeps the answer');

  flow = reduceFlow(flow, { type: 'next' }).state;
  assert.equal(flow.step, 'firstLook');
  const after = await app.call('Settings/get', {});
  assert.deepEqual(
    after,
    { ...settings, host: { ...settings.host, openAtLogin: true } },
    'Settings → General shows what the step set, and nothing else changed',
  );
});

test('Skip asks nothing and writes nothing; Esc goes back to the AI step the same way', async t => {
  const app = await firstRun(t);
  let flow = walk(initialFlow(), toPermissions);
  const settings = await app.call('Settings/get', {});
  const audits = app.auditCount();
  await shown(app);

  const esc = reduceFlow(flow, { type: 'esc' });
  assert.equal(esc.state.step, 'ai');
  assert.deepEqual(esc.effects, [], 'Esc runs nothing');
  flow = reduceFlow(esc.state, { type: 'next' }).state;
  assert.equal(flow.step, 'permissions');

  // "Skip for now" and Continue with nothing chosen are both the step's onDone: the next step, and nothing else.
  const skip = reduceFlow(flow, { type: 'next' });
  assert.equal(skip.state.step, 'firstLook');
  assert.deepEqual(skip.effects, []);
  assert.deepEqual(app.os.asked, [], 'no OS prompt, no notification, no login item');
  assert.deepEqual(await app.ports.login({}), { enabled: false });
  assert.deepEqual(app.opened, []);
  assert.deepEqual(await app.call('Settings/get', {}), settings);
  assert.equal(app.auditCount(), audits);
});

test('no speech key: the microphone row says Voice needs one, and Add a speech key goes back to the AI step', async t => {
  const app = await firstRun(t);
  const flow = walk(initialFlow(), toPermissions);
  const settings = await app.call('Settings/get', {});
  const providers = (await app.ports.providers()).list;
  const speechKey = speechKeyOf(providers, settings.ai.features.voice.provider);
  assert.equal(speechKey, undefined);
  assert.ok(microphoneDetail(speechKey, 'notDetermined').includes(PERMISSIONS_COPY.noSpeechKey));
  assert.equal(reduceFlow(flow, { type: 'esc' }).state.step, 'ai', 'chrome.onBack is Esc');
});

test('with a Groq key, the microphone row says where speech goes', async t => {
  const app = await firstRun(t, { GROQ_API_KEY: FAKE_KEY });
  const settings = await app.call('Settings/get', {});
  assert.equal(settings.ai.features.voice.provider, 'groq', 'Groq is the default for Voice');
  const speechKey = speechKeyOf(
    (await app.ports.providers()).list,
    settings.ai.features.voice.provider,
  );
  assert.equal(speechKey, 'Groq');
  assert.equal(
    microphoneDetail(speechKey, 'notDetermined'),
    'Hold A to dictate to Ask, or R to dictate a reply. Speech goes to Groq to become text.',
  );
  assert.deepEqual(app.os.asked, []);
});
