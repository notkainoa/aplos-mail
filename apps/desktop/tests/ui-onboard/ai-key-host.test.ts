// The first run's AI step on the real engine (S6d, RETHINK Part 5 item 3): your own key with Groq as the easy path, or
// "Skip, sort without AI". The step's own ports (`steps/ai.ports.ts`) run over an engine session, the key goes to the
// real AI host's vault through `Ai/setKey`, and the fetch every provider call would use is a stub: no Groq call is
// ever made. A synthetic `.example` account and a made-up key. Run:
//   cd apps/desktop && npx tsx --test tests/ui-onboard/ai-key-host.test.ts
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { createAiHost } from '../../src/host/ai/index';
import { createCipher } from '../../src/main/keyring';
import {
  initialFlow,
  reduceFlow,
  type FlowEvent,
  type FlowState,
} from '../../src/renderer/onboarding/flow';
import {
  aiPortsFrom,
  type AiApi,
  type AiPorts,
} from '../../src/renderer/onboarding/steps/ai.ports';
import {
  aiEsc,
  consentGrant,
  currentChoice,
  featuresFor,
  initialAi,
  needsConsent,
  reduceAi,
  type AiInputs,
  type AiModelInfo,
  type AiState,
} from '../../src/renderer/onboarding/steps/ai.model';
import { createLogger } from '../../../../packages/engine/src/diag/log';
import { createEngine, laneExtensions } from '../../../../packages/engine/src/index';
import { runJobs } from '../../../../packages/engine/src/ai/impl/runner';
import { openStore } from '../../../../packages/engine/src/store';
import { manualClock, silentDeadlines } from '../../../../packages/engine/tests/runtime.helpers';
import {
  ACCOUNT,
  accountWrite,
  folderWrites,
  msg,
  tempDb,
} from '../../../../packages/engine/tests/store/helpers';

/** Made up: the shape of a Groq key, never a real one. */
const FAKE_KEY = 'gsk_madeUpOnboardingTestKey000000000000000000000000';

const toAi: FlowEvent[] = [
  { type: 'next' },
  { type: 'connectStarted', connectId: 'c1' },
  { type: 'connectResolved', connectId: 'c1', outcome: 'connected', accountId: ACCOUNT },
  { type: 'next' },
];

/** One parcel notice from a shop, so the plain-facts sorter has something to place. */
const parcel = msg('m1', 'T-thread', 5, {
  from: { address: 'pelican@shop.example', name: 'Pelican Shop' },
  subject: 'Your order',
  snippet: 'Your parcel ships with Pelican Post and arrives soon.',
  listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
  listAuthenticated: true,
});

/** The app's composition with the network cut: the AI host gets a stub fetch and an empty environment. */
async function firstRun(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'aplos-ai-key-'));
  const vaultPath = join(dir, 'ai-keys.json');
  const file = tempDb();
  const fetched: string[] = [];
  const offline = (async (input: unknown) => {
    fetched.push(String(input));
    throw new TypeError('offline');
  }) as typeof fetch;
  const realFetch = globalThis.fetch;
  globalThis.fetch = offline;

  const logged: string[] = [];
  const clock = manualClock();
  const store = openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const log = createLogger({
    sink: { write: line => void logged.push(JSON.stringify(line)) },
    salt: 'ai-key',
    clock,
  });
  const engine = await createEngine({
    store,
    clock,
    log,
    ports: {
      deadlines: silentDeadlines(),
      aiTransport: createAiHost({
        fetch: offline,
        env: {},
        vaultPath,
        seal: createCipher(randomBytes(32)),
      }),
    },
  });
  store.commit({
    opId: 'sync',
    origin: 'sync',
    writes: [{ ...accountWrite, aiAllowed: true }, ...folderWrites, parcel],
  });
  t.after(async () => {
    globalThis.fetch = realFetch;
    await engine.close();
    store.close();
    file.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const session = engine.connect();
  let op = 0;
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    session.call(method, args) as Promise<Output<M>>;
  const data = {
    ai: {
      providers: () => call('Ai/providers', {}),
      models: args => call('Ai/models', args),
      setKey: args => call('Ai/setKey', args),
      testKey: args => call('Ai/testKey', args),
    },
    settings: { set: args => call('Settings/set', { ...args, opId: `onb-${(op += 1)}` }) },
    consent: { grant: args => call('Consent/grant', args) },
  } as AiApi;
  const ports = aiPortsFrom(data);

  /** Everything Aplos keeps on disk outside the key vault: the database and its journal. */
  const disk = () =>
    readdirSync(join(file.path, '..'))
      .map(name => readFileSync(join(file.path, '..', name)).toString('latin1'))
      .join('\n');
  const auditCount = () =>
    store.read(q => q.get<{ n: number }>('SELECT count(*) AS n FROM audit_log')!.n);
  const record = () =>
    store.read(q =>
      q.get<{ decided_by: string }>(
        `SELECT r.decided_by FROM thread_record r JOIN threads t ON t.id = r.thread_id
        WHERE t.remote_id = 'T-thread'`,
      ),
    );
  const runQueue = () => runJobs(engine.services, clock.now());
  return { call, ports, vaultPath, fetched, logged, disk, auditCount, record, runQueue };
}

function walk(state: FlowState, events: readonly FlowEvent[]): FlowState {
  return events.reduce((s, event) => reduceFlow(s, event).state, state);
}

/** What the step's container reads before it draws: the provider table, Groq's models, settings and consent. */
async function inputsOf(
  app: Awaited<ReturnType<typeof firstRun>>,
  ports: AiPorts,
): Promise<AiInputs> {
  const [providers, groq, settings, consent] = await Promise.all([
    ports.providers(),
    ports.models({ provider: 'groq' }),
    app.call('Settings/get', {}),
    app.call('Consent/get', {}),
  ]);
  const models: Record<string, readonly AiModelInfo[]> = { groq: groq.list };
  return { providers: providers.list, models, features: settings.ai.features, consent };
}

const groqOf = (inputs: AiInputs) => inputs.providers?.find(p => p.id === 'groq');

test('your own Groq key: saved through Ai/setKey, every feature on Groq, the key never logged or stored outside the vault', async t => {
  const app = await firstRun(t);
  let flow = walk(initialFlow(), toAi);
  assert.equal(flow.step, 'ai');

  let inputs = await inputsOf(app, app.ports);
  assert.equal(groqOf(inputs)?.keySource, 'none');
  let ai: AiState = initialAi();
  assert.equal(ai.chosen, 'groq', 'Groq is the easy path');
  assert.equal(currentChoice(ai, inputs), undefined, 'no key yet: Continue waits for one');

  ai = reduceAi(ai, { type: 'editKey', text: FAKE_KEY });
  const key = ai.keyDraft;
  ai = reduceAi(ai, { type: 'keySaving' });
  assert.equal(ai.keyDraft, '', 'the field is cleared before the call');
  assert.deepEqual(await app.ports.setKey({ provider: 'groq', key }), { keySource: 'keychain' });
  ai = reduceAi(ai, { type: 'keySaved' });

  inputs = await inputsOf(app, app.ports);
  assert.equal(groqOf(inputs)?.keySource, 'keychain');
  const choice = currentChoice(ai, inputs);
  assert.equal(choice?.provider, 'groq');
  await app.ports.setSettings({ ai: { features: featuresFor(choice!, inputs) } });
  if (needsConsent(inputs.consent, choice!))
    await app.ports.grantConsent(consentGrant(inputs.consent, choice!));
  flow = reduceFlow(flow, { type: 'next' }).state;
  assert.equal(flow.step, 'permissions');

  const settings = await app.call('Settings/get', {});
  for (const feature of ['ask', 'summaries', 'drafts', 'plans'] as const)
    assert.deepEqual(settings.ai.features[feature], choice, `${feature} uses Groq`);
  assert.equal((await app.call('Consent/get', {})).granted, true);
  assert.ok(existsSync(app.vaultPath), 'the key is in the vault');
  assert.equal(app.disk().includes(key), false, 'the database never holds the key');
  assert.equal(app.logged.join('\n').includes(key), false, 'the log never holds the key');
  // With a key the step asks Groq for its model list; the stub answers "offline" and the curated list stands.
  assert.deepEqual(
    app.fetched.map(url => new URL(url).pathname.endsWith('/models')),
    app.fetched.map(() => true),
    `only the model list was asked for, and only of the stub: ${app.fetched.join(', ')}`,
  );
});

test('Esc on the AI step writes nothing; Skip, sort without AI leaves the plain-facts sorter on', async t => {
  const app = await firstRun(t);
  let flow = walk(initialFlow(), toAi);
  const before = await app.call('Settings/get', {});
  const audits = app.auditCount();

  // A key typed but not saved, then Esc: the step has nothing open, so the window goes back a step.
  const typed = reduceAi(initialAi(), { type: 'editKey', text: FAKE_KEY });
  const esc = aiEsc(typed);
  assert.equal(esc.handled, false);
  const back = reduceFlow(flow, { type: 'esc' });
  flow = back.state;
  assert.equal(flow.step, 'accounts');
  assert.deepEqual(back.effects, [], 'Esc runs nothing');
  assert.deepEqual(await app.call('Settings/get', {}), before);
  assert.equal(app.auditCount(), audits);
  assert.equal(existsSync(app.vaultPath), false, 'no key saved');

  // Back to the step, then "Skip, sort without AI": the step's onDone, with no call.
  flow = walk(flow, [{ type: 'next' }, { type: 'next' }]);
  assert.equal(flow.step, 'permissions');
  assert.deepEqual(await app.call('Settings/get', {}), before);
  assert.equal(app.auditCount(), audits);

  const inputs = await inputsOf(app, app.ports);
  assert.equal(groqOf(inputs)?.keySource, 'none');
  await app.runQueue();
  assert.equal(app.record()?.decided_by, 'facts', 'the parcel stays sorted by plain facts');
  assert.equal(app.fetched.length, 0, 'no provider is ever called');
  assert.equal(app.disk().includes(FAKE_KEY), false);
  assert.equal(app.logged.join('\n').includes(FAKE_KEY), false);
});
