// The onboarding window across launches (S6c), on the real engine over one synthetic profile kept on disk: the first
// launch of a fresh profile opens onboarding alone, finishing it hands over to the mail window on Home, and the next
// launch of the same profile opens the mail window and never onboarding. Main's window controller runs as main wires
// it (`main/windows.ts`), over fake windows; `Session/get` and `Setup/*` are the engine's. Invented `.example` account.
// Run: cd apps/desktop && npx tsx --test tests/ui-onboard/launch-host.test.ts
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  createOnboarding,
  readSessionFacts,
  type OnboardingDeps,
  type SessionFacts,
  type WindowChoice,
  type WindowPort,
} from '../../src/host/lifecycle';
import {
  initialFlow,
  reduceFlow,
  type FlowEffect,
  type FlowEvent,
  type FlowState,
} from '../../src/renderer/onboarding/flow';
import { createLogger } from '../../../../packages/engine/src/diag/log';
import { createEngine, laneExtensions } from '../../../../packages/engine/src/index';
import { openStore } from '../../../../packages/engine/src/store';
import { manualClock } from '../../../../packages/engine/tests/runtime.helpers';
import {
  ACCOUNT,
  T0,
  accountWrite,
  folderWrites,
  tempDb,
} from '../../../../packages/engine/tests/store/helpers';

const LAUNCHES = [T0, T0 + 86_400_000];

class FakeWindow implements WindowPort {
  static next = 1;
  readonly id = FakeWindow.next++;
  destroyed = false;
  visible = false;
  painted = false;
  private readonly ready: Array<() => void> = [];
  private readonly closed: Array<() => void> = [];
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  hasPainted = () => this.painted;
  isMinimized = () => false;
  restore = () => undefined;
  show = () => {
    this.visible = true;
  };
  focus = () => undefined;
  close = () => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    for (const listener of this.closed.splice(0)) listener();
  };
  onReadyToShow = (listener: () => void) => void this.ready.push(listener);
  onClosed = (listener: () => void) => void this.closed.push(listener);
  paint() {
    this.painted = true;
    for (const listener of this.ready.splice(0)) listener();
  }
}

type Call = <T>(method: string, args: unknown) => Promise<T>;

/** One launch of the app on `profile`: the real engine over the profile's store, and main's window controller. */
async function launch(t: TestContext, profile: ReturnType<typeof tempDb>, now: number) {
  const store = openStore(profile.open(), { now: () => now, extensions: laneExtensions() });
  const clock = manualClock(now);
  const log = createLogger({ sink: { write: () => undefined }, salt: 'launch', clock });
  const engine = await createEngine({ store, clock, log });
  let quit = false;
  const quitApp = async () => {
    if (quit) return;
    quit = true;
    await engine.close();
    store.close();
  };
  t.after(quitApp);
  const session = engine.connect();
  const call: Call = (method, args) => session.call(method as never, args as never) as never;

  const windows = { onboarding: [] as FakeWindow[], mail: [] as FakeWindow[], navigated: 0 };
  let mail: FakeWindow | undefined;
  const deps: OnboardingDeps = {
    createOnboarding: () => {
      const win = new FakeWindow();
      windows.onboarding.push(win);
      return win;
    },
    createMail: () => {
      mail = new FakeWindow();
      windows.mail.push(mail);
      return mail;
    },
    currentMail: () => (mail && !mail.destroyed ? mail : undefined),
    endSetup: () => call('Setup/end', { reason: 'closed' }),
    announceShown: () => undefined,
    navigate: () => {
      windows.navigated += 1;
    },
    isQuitting: () => quit,
    testMode: false,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: handle => clearTimeout(handle as NodeJS.Timeout),
  };
  const onboarding = createOnboarding(deps);
  // What `realEngine.session()` reads on main's control connection, through the same retry `sessionFacts()` uses.
  const facts = await readSessionFacts(async () => {
    const answer = await call<Partial<SessionFacts>>('Session/get', {});
    return { hasAccounts: answer.hasAccounts === true, setup: answer.setup ?? {} };
  }, undefined);
  const choice: WindowChoice = onboarding.start(facts, { atLogin: false });
  if (choice === 'mail') deps.createMail();
  return { store, call, onboarding, windows, facts, choice, quitApp };
}

type Launch = Awaited<ReturnType<typeof launch>>;

/** The onboarding window's renderer: each flow event through the step machine, its effects run the way the window runs them. */
async function drive(app: Launch, events: readonly FlowEvent[]): Promise<FlowState> {
  const { setupId } = await app.call<{ setupId: string }>('Setup/begin', { origin: 'onboarding' });
  let state = initialFlow();
  for (const event of events) {
    if (event.type === 'connectResolved' && event.outcome === 'connected')
      app.store.commit({
        opId: 'connect',
        origin: 'sync',
        writes: [accountWrite, ...folderWrites],
      });
    const result = reduceFlow(state, event);
    state = result.state;
    for (const effect of result.effects) await run(app, effect, setupId);
  }
  return state;
}

async function run(app: Launch, effect: FlowEffect, setupId: string) {
  if (effect.type === 'setupEnd') {
    await app.call('Setup/end', { setupId, reason: effect.reason });
    return;
  }
  if (effect.type !== 'handoff') return;
  const handoff = app.onboarding.finish(effect.to ? { to: effect.to } : {});
  // The mail window paints its first frame (Home); the welcome window closes only then.
  app.windows.mail.at(-1)?.paint();
  await handoff;
}

const connectGmail: FlowEvent[] = [
  { type: 'next' },
  { type: 'connectStarted', connectId: 'c1' },
  { type: 'connectResolved', connectId: 'c1', outcome: 'connected', accountId: ACCOUNT },
];
/** Gmail → AI skipped (sorting works without a key) → first look → keys → first sync → Open Aplos. */
const firstRun: FlowEvent[] = [
  ...connectGmail,
  { type: 'next' },
  { type: 'next' },
  { type: 'next' },
  { type: 'next' },
  { type: 'next' },
  { type: 'open' },
];

function profileFor(t: TestContext) {
  const profile = tempDb();
  t.after(() => profile.cleanup());
  return profile;
}

test('a fresh profile opens onboarding alone; finishing it lands on Home; the next launch skips it', async t => {
  const profile = profileFor(t);
  const first = await launch(t, profile, LAUNCHES[0]!);
  assert.deepEqual(first.facts, { hasAccounts: false, setup: {} }, 'a fresh profile');
  assert.equal(first.choice, 'onboarding');
  assert.equal(first.windows.onboarding.length, 1);
  assert.equal(first.windows.mail.length, 0, 'no mail window until the handoff');

  const state = await drive(first, firstRun);
  assert.equal(state.step, 'firstSync');
  const [welcome] = first.windows.onboarding;
  const [mail] = first.windows.mail;
  assert.equal(welcome!.destroyed, true, 'the welcome window is gone');
  assert.equal(first.windows.mail.length, 1, 'one mail window');
  assert.equal(mail!.visible, true, 'the mail window is up');
  assert.equal(first.windows.navigated, 0, 'no destination: the mail window opens on Home');
  assert.equal(first.onboarding.isOpen(), false);
  await first.quitApp();

  const second = await launch(t, profile, LAUNCHES[1]!);
  assert.equal(second.facts.hasAccounts, true);
  assert.equal(second.facts.setup.completedAt, LAUNCHES[0], 'the finish is on disk');
  assert.equal(second.choice, 'mail');
  assert.equal(second.windows.onboarding.length, 0, 'onboarding never opens');
  assert.equal(second.windows.mail.length, 1);
  assert.equal(
    second.onboarding.activate(second.facts),
    'open-mail',
    'a Dock click before paint: mail, never onboarding',
  );
  assert.equal(second.windows.onboarding.length, 0);
});

test('Skip setup with no account: the next launch skips onboarding too', async t => {
  const profile = profileFor(t);
  const first = await launch(t, profile, LAUNCHES[0]!);
  assert.equal(first.choice, 'onboarding');
  await drive(first, [{ type: 'skip' }]);
  assert.equal(first.windows.onboarding[0]!.destroyed, true);
  assert.equal(first.windows.mail[0]?.visible, true);
  await first.quitApp();

  const second = await launch(t, profile, LAUNCHES[1]!);
  assert.deepEqual(second.facts, {
    hasAccounts: false,
    setup: { startedAt: LAUNCHES[0], skippedAt: LAUNCHES[0] },
  });
  assert.equal(second.choice, 'mail');
  assert.equal(second.windows.onboarding.length, 0);
});

test('quitting before connecting anything: the next launch opens onboarding again', async t => {
  const profile = profileFor(t);
  const first = await launch(t, profile, LAUNCHES[0]!);
  assert.equal(first.choice, 'onboarding');
  await drive(first, [{ type: 'next' }, { type: 'close' }]);
  first.windows.onboarding[0]!.close();
  await first.quitApp();

  const second = await launch(t, profile, LAUNCHES[1]!);
  assert.deepEqual(second.facts, { hasAccounts: false, setup: { startedAt: LAUNCHES[0] } });
  assert.equal(second.choice, 'onboarding');
  assert.equal(second.windows.onboarding.length, 1);
});
