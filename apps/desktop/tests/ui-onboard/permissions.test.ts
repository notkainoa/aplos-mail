// S6f: the Voice and permissions step's model, controller, focus stability and rows (DESIGN 7.11 step 4).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stepStates } from '../../src/renderer/onboarding/steps/states';
import {
  nextFocusAfterRow,
  PermissionsStep,
} from '../../src/renderer/onboarding/steps/Permissions';
import {
  answerYes,
  createPermissionsController,
  initialPermissions,
  loginMismatchLine,
  loginRefusedLine,
  micState,
  microphoneDetail,
  notificationState,
  PERMISSIONS_COPY,
  readRows,
  reducePermissions,
  speechKeyOf,
  type PermissionsPorts,
} from '../../src/renderer/onboarding/steps/permissions.model';
import type { AiProvider } from '../../src/renderer/data';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Ports that record every call and refuse whatever `refuse` names. */
function ports(refuse: readonly string[] = []) {
  const calls: string[] = [];
  const answer = <T>(name: string, value: T) => {
    calls.push(name);
    return refuse.includes(name) ? Promise.reject(new Error('refused')) : Promise.resolve(value);
  };
  const p: PermissionsPorts = {
    microphone: input =>
      answer(input.check ? 'checkMicrophone' : 'askMicrophone', {
        granted: !input.check,
        status: input.check ? 'not-determined' : 'granted',
      }),
    notifications: () => answer('notifications', { status: 'unknown' }),
    notificationTest: () => answer('notificationTest', { ok: true }),
    login: input => answer(`login:${String(input.enabled)}`, { enabled: input.enabled === true }),
    openSettings: input => answer(`openSettings:${input.pane}`, { ok: true }),
    providers: () => answer('providers', { list: [] }),
    setSettings: patch => answer(`setSettings:${JSON.stringify(patch)}`, {}),
  };
  return { calls, p };
}

describe('the rows', () => {
  test('reading checks every row without a prompt', async () => {
    const { calls, p } = ports();
    const state = reducePermissions(initialPermissions(), await readRows(p));
    assert.deepEqual(calls.sort(), ['checkMicrophone', 'login:undefined', 'notifications']);
    assert.deepEqual(state, {
      microphone: 'notDetermined',
      notifications: 'unknown',
      openAtLogin: false,
      asking: {},
      touched: {},
      errors: {},
    });
  });

  test('a row main cannot read says it is not available here', async () => {
    const { p } = ports(['checkMicrophone', 'login:undefined']);
    const state = reducePermissions(initialPermissions(), await readRows(p));
    assert.equal(state.microphone, 'unavailable');
    assert.equal(state.openAtLogin, undefined);
  });

  test('yes to the microphone asks, and nothing else', async () => {
    const { calls, p } = ports();
    const state = reducePermissions(initialPermissions(), await answerYes(p, 'microphone'));
    assert.deepEqual(calls, ['askMicrophone']);
    assert.equal(state.microphone, 'granted');
    assert.deepEqual(state.errors, {});
  });

  test('yes to notifications posts one; macOS gives no answer back, so the row says Asked', async () => {
    const { calls, p } = ports();
    const state = reducePermissions(initialPermissions(), await answerYes(p, 'notifications'));
    assert.deepEqual(calls, ['notificationTest', 'notifications']);
    assert.equal(state.notifications, 'asked');
    assert.deepEqual(state.errors, {});
  });

  test('a refused microphone or notification prompt leaves the row unchanged and shows a calm inline error', async () => {
    const mic = ports(['askMicrophone']);
    let state = reducePermissions(initialPermissions(), { type: 'asking', kind: 'microphone' });
    state = reducePermissions(state, await answerYes(mic.p, 'microphone'));
    assert.equal(state.microphone, 'unknown');
    assert.equal(state.asking.microphone, undefined);
    assert.equal(state.errors.microphone?.text, PERMISSIONS_COPY.micFailed);
    assert.equal(state.errors.microphone?.retryable, true);
    assert.ok(!state.errors.microphone?.text.includes('!'));

    const notif = ports(['notificationTest']);
    state = reducePermissions(state, { type: 'asking', kind: 'notifications' });
    state = reducePermissions(state, await answerYes(notif.p, 'notifications'));
    assert.equal(state.notifications, 'unknown');
    assert.equal(state.asking.notifications, undefined);
    assert.equal(state.errors.notifications?.text, PERMISSIONS_COPY.notificationsFailed);
    assert.equal(state.errors.notifications?.retryable, true);
    assert.ok(!state.errors.notifications?.text.includes('!'));
  });

  test('a refused openSettings surfaces a calm inline error', async () => {
    const { p } = ports(['openSettings:microphone']);
    const controller = createPermissionsController(p);
    assert.equal(await controller.openSettings('microphone'), false);
    assert.equal(controller.state().errors.microphone?.text, PERMISSIONS_COPY.openSettingsFailed);
    assert.equal(controller.state().errors.microphone?.retryable, false);
  });

  test('macOS status words', () => {
    assert.equal(micState({ granted: false, status: 'restricted' }), 'denied');
    assert.equal(micState({ granted: false, status: 'not-determined' }), 'notDetermined');
    assert.equal(notificationState({ status: 'denied' }), 'denied');
    assert.equal(notificationState({ status: 'unknown' }), 'unknown');
  });
});

describe('open at login (#714 parity)', () => {
  test('sets macOS then saves Settings, both ways', async () => {
    const { calls, p } = ports();
    const controller = createPermissionsController(p);
    assert.equal(await controller.setOpenAtLogin(true), true);
    assert.equal(controller.state().openAtLogin, true);
    assert.equal(await controller.setOpenAtLogin(false), true);
    assert.equal(controller.state().openAtLogin, false);
    assert.deepEqual(calls, [
      'login:true',
      'setSettings:{"host":{"openAtLogin":true}}',
      'login:false',
      'setSettings:{"host":{"openAtLogin":false}}',
    ]);
    assert.deepEqual(controller.state().errors, {});
  });

  test('rejected System/login writes nothing to Settings and offers Retry', async () => {
    let attempts = 0;
    const settingsWrites: unknown[] = [];
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: async input => {
        attempts += 1;
        if (attempts === 1) throw new Error('macOS refused');
        return { enabled: input.enabled === true };
      },
      setSettings: async patch => {
        settingsWrites.push(patch);
        return {};
      },
    };
    const controller = createPermissionsController(custom);
    assert.equal(await controller.setOpenAtLogin(true), false);
    assert.deepEqual(settingsWrites, []);
    assert.equal(controller.state().openAtLogin, false);
    assert.equal(controller.state().errors.login?.text, PERMISSIONS_COPY.loginFailed);
    assert.equal(controller.state().errors.login?.retryable, true);
    assert.equal(controller.state().errors.login?.retryEnabled, true);

    assert.equal(
      await controller.setOpenAtLogin(controller.state().errors.login!.retryEnabled!),
      true,
    );
    assert.equal(controller.state().openAtLogin, true);
    assert.equal(controller.state().errors.login, undefined);
    assert.deepEqual(settingsWrites, [{ host: { openAtLogin: true } }]);
  });

  test('macOS refusing the requested state saves macOS’s actual state and shows an honest notice', async () => {
    const settingsWrites: unknown[] = [];
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: async () => ({ enabled: false }),
      setSettings: async patch => {
        settingsWrites.push(patch);
        return {};
      },
    };
    const controller = createPermissionsController(custom);
    assert.equal(await controller.setOpenAtLogin(true), false);
    assert.deepEqual(settingsWrites, [{ host: { openAtLogin: false } }]);
    assert.equal(controller.state().openAtLogin, false);
    assert.equal(controller.state().errors.login?.text, loginRefusedLine(false));
    assert.equal(controller.state().errors.login?.retryable, true);
    assert.equal(controller.state().errors.login?.retryEnabled, true);
  });

  test('Settings/set failure after macOS changed rolls macOS back to prior and offers Retry', async () => {
    const loginCalls: Array<boolean | undefined> = [];
    let writeAttempts = 0;
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: async input => {
        loginCalls.push(input.enabled);
        return { enabled: input.enabled === true };
      },
      setSettings: async () => {
        writeAttempts += 1;
        if (writeAttempts === 1) throw new Error('settings refused');
        return {};
      },
    };
    const controller = createPermissionsController(custom);
    assert.equal(await controller.setOpenAtLogin(true), false);
    assert.deepEqual(loginCalls, [true, false], 'rolled back macOS to prior false');
    assert.equal(controller.state().openAtLogin, false);
    assert.equal(controller.state().errors.login?.text, PERMISSIONS_COPY.loginSaveFailed);
    assert.equal(controller.state().errors.login?.retryable, true);
    assert.equal(controller.state().errors.login?.retryEnabled, true);

    assert.equal(await controller.setOpenAtLogin(true), true);
    assert.deepEqual(loginCalls, [true, false, true]);
    assert.equal(controller.state().openAtLogin, true);
    assert.equal(controller.state().errors.login, undefined);
  });

  test('Settings/set failure when rollback rejects reports honest mismatch notice with Retry', async () => {
    const loginCalls: Array<boolean | undefined> = [];
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: async input => {
        loginCalls.push(input.enabled);
        if (input.enabled === false) throw new Error('rollback refused');
        return { enabled: true };
      },
      setSettings: async () => {
        throw new Error('settings refused');
      },
    };
    const controller = createPermissionsController(custom);
    assert.equal(await controller.setOpenAtLogin(true), false);
    assert.deepEqual(loginCalls, [true, false]);
    assert.equal(controller.state().openAtLogin, false);
    assert.equal(controller.state().errors.login?.text, loginMismatchLine(true));
    assert.equal(controller.state().errors.login?.retryable, true);
    assert.equal(controller.state().errors.login?.retryEnabled, true);
  });

  test('Settings/set failure when rollback returns non-prior state reports honest mismatch notice', async () => {
    const loginCalls: Array<boolean | undefined> = [];
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: async input => {
        loginCalls.push(input.enabled);
        // Rollback attempt for `false` still answers `true`.
        return { enabled: true };
      },
      setSettings: async () => {
        throw new Error('settings refused');
      },
    };
    const controller = createPermissionsController(custom);
    assert.equal(await controller.setOpenAtLogin(true), false);
    assert.deepEqual(loginCalls, [true, false]);
    assert.equal(controller.state().openAtLogin, false);
    assert.equal(controller.state().errors.login?.text, loginMismatchLine(true));
  });

  test('Settings/set failure skips rollback when macOS did not change from prior', async () => {
    const loginCalls: Array<boolean | undefined> = [];
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: async input => {
        loginCalls.push(input.enabled);
        return { enabled: false };
      },
      setSettings: async () => {
        throw new Error('settings refused');
      },
    };
    const controller = createPermissionsController(custom);
    assert.equal(await controller.setOpenAtLogin(true), false);
    assert.deepEqual(loginCalls, [true], 'no rollback when answer === prior');
    assert.equal(controller.state().errors.login?.text, PERMISSIONS_COPY.loginSaveFailed);
  });

  test('serializes overlapping open-at-login toggles while one is in flight', async () => {
    const gate = deferred<{ enabled: boolean }>();
    const loginCalls: Array<boolean | undefined> = [];
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      login: input => {
        loginCalls.push(input.enabled);
        return gate.promise;
      },
    };
    const controller = createPermissionsController(custom);
    const first = controller.setOpenAtLogin(true);
    const second = controller.setOpenAtLogin(false);
    assert.equal(await second, false, 'overlapping toggle ignored while first is in flight');
    assert.equal(controller.state().asking.login, true);
    gate.resolve({ enabled: true });
    assert.equal(await first, true);
    assert.deepEqual(loginCalls, [true]);
    assert.equal(controller.state().asking.login, undefined);
    assert.equal(controller.state().openAtLogin, true);
  });
});

describe('concurrency and initial readRows race', () => {
  test('per-row asking: asking Notifications while Microphone is pending never clears Microphone busy state or allows duplicate prompts', async () => {
    const micGate = deferred<{ granted: boolean; status: string }>();
    const notifGate = deferred<{ ok: true }>();
    let micCalls = 0;
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      microphone: () => {
        micCalls += 1;
        return micGate.promise;
      },
      notificationTest: () => notifGate.promise,
    };
    const controller = createPermissionsController(custom);

    const micRun = controller.ask('microphone');
    const notifRun = controller.ask('notifications');
    assert.equal(controller.state().asking.microphone, true);
    assert.equal(controller.state().asking.notifications, true);

    // Duplicate microphone click while pending is ignored.
    assert.equal(await controller.ask('microphone'), false);
    assert.equal(micCalls, 1);

    // Notifications finishing must NOT clear Microphone's busy state.
    notifGate.resolve({ ok: true });
    assert.equal(await notifRun, true);
    assert.equal(controller.state().notifications, 'asked');
    assert.equal(controller.state().asking.notifications, undefined);
    assert.equal(controller.state().asking.microphone, true);

    // Duplicate microphone click is STILL blocked while mic prompt is in flight.
    assert.equal(await controller.ask('microphone'), false);
    assert.equal(micCalls, 1);

    micGate.resolve({ granted: true, status: 'granted' });
    assert.equal(await micRun, true);
    assert.equal(controller.state().microphone, 'granted');
    assert.equal(controller.state().asking.microphone, undefined);
  });

  test('late initial readRows never overwrites rows the user already clicked or toggled', async () => {
    const readMic = deferred<{ granted: boolean; status: string }>();
    const readNotif = deferred<{ status: 'unknown' | 'notDetermined' | 'granted' | 'denied' }>();
    const readLogin = deferred<{ enabled: boolean }>();
    const { p } = ports();
    const custom: PermissionsPorts = {
      ...p,
      microphone: input =>
        input.check ? readMic.promise : Promise.resolve({ granted: true, status: 'granted' }),
      notifications: () => readNotif.promise,
      login: input =>
        input.enabled === undefined
          ? readLogin.promise
          : Promise.resolve({ enabled: input.enabled }),
    };
    const controller = createPermissionsController(custom);

    const initialRead = controller.read();
    // User interacts with Microphone and Open at login before initial readRows resolves.
    assert.equal(await controller.ask('microphone'), true);
    assert.equal(await controller.setOpenAtLogin(true), true);
    assert.equal(controller.state().microphone, 'granted');
    assert.equal(controller.state().openAtLogin, true);

    // Now the stale initial readRows resolves with pre-interaction values.
    readMic.resolve({ granted: false, status: 'not-determined' });
    readNotif.resolve({ status: 'notDetermined' });
    readLogin.resolve({ enabled: false });
    await initialRead;

    assert.equal(controller.state().microphone, 'granted', 'touched microphone preserved');
    assert.equal(controller.state().openAtLogin, true, 'touched login preserved');
    assert.equal(
      controller.state().notifications,
      'notDetermined',
      'untouched notifications still populated by readRows',
    );
  });
});

describe('the speech key and providers loading state', () => {
  const row = (id: string, keySource: string) => ({ id, keySource }) as unknown as AiProvider;

  test('named when Voice’s provider has a key, Groq by default', () => {
    assert.equal(speechKeyOf([row('groq', 'env')], undefined), 'Groq');
    assert.equal(speechKeyOf([row('openai', 'keychain')], 'openai'), 'OpenAI');
  });

  test('absent when Voice’s provider has no key, or cannot turn speech into text', () => {
    assert.equal(speechKeyOf([row('groq', 'none'), row('openai', 'keychain')], 'groq'), undefined);
    assert.equal(speechKeyOf([row('claude', 'env')], 'claude'), undefined);
    assert.equal(speechKeyOf(undefined, 'groq'), undefined);
  });

  test('while providers are loading, does not flash no-speech-key copy or Add a speech key button', () => {
    assert.equal(microphoneDetail(undefined, 'notDetermined', true), PERMISSIONS_COPY.hold);
    const noop = () => {};
    const html = renderToStaticMarkup(
      createElement(PermissionsStep, {
        chrome: { dashes: { step: 4, of: 6 }, connected: true, onBack: noop },
        state: {
          ...initialPermissions(),
          microphone: 'notDetermined',
          notifications: 'notDetermined',
        },
        speechKeyLoading: true,
        onAllow: noop,
        onOpenAtLogin: noop,
        onOpenSettings: noop,
        onAddKey: noop,
        onContinue: noop,
        onSkip: noop,
      }),
    );
    assert.ok(html.includes(PERMISSIONS_COPY.hold));
    assert.ok(!html.includes(PERMISSIONS_COPY.noSpeechKey), 'no flash before providers resolve');
    assert.ok(!html.includes(PERMISSIONS_COPY.addKey), 'no Add a speech key button while loading');
  });
});

describe('keyboard focus stability', () => {
  function fakeRoot(selectors: Record<string, HTMLElement | null>): ParentNode {
    return {
      querySelector: (selector: string) => selectors[selector] ?? null,
    } as unknown as ParentNode;
  }

  test('moves focus to the next interactive row or Continue when Allow… unmounts', () => {
    const notifBtn = { id: 'notif-btn' } as unknown as HTMLElement;
    const loginSwitch = { id: 'login-switch' } as unknown as HTMLElement;
    const continueBtn = { id: 'continue-btn' } as unknown as HTMLElement;

    assert.equal(
      nextFocusAfterRow(
        fakeRoot({
          '#onb-perm-notifications button:not([disabled])': notifBtn,
          '#onb-perm-login button:not([disabled])': loginSwitch,
          '.ui-onboarding-step__actions button:not([disabled])': continueBtn,
        }),
        'microphone',
      ),
      notifBtn,
    );
    assert.equal(
      nextFocusAfterRow(
        fakeRoot({
          '#onb-perm-login button:not([disabled])': loginSwitch,
          '.ui-onboarding-step__actions button:not([disabled])': continueBtn,
        }),
        'microphone',
      ),
      loginSwitch,
    );
    assert.equal(
      nextFocusAfterRow(
        fakeRoot({
          '.ui-onboarding-step__actions button:not([disabled])': continueBtn,
        }),
        'microphone',
      ),
      continueBtn,
    );
    assert.equal(
      nextFocusAfterRow(
        fakeRoot({
          '#onb-perm-login button:not([disabled])': loginSwitch,
          '.ui-onboarding-step__actions button:not([disabled])': continueBtn,
        }),
        'notifications',
      ),
      loginSwitch,
    );
    assert.equal(
      nextFocusAfterRow(
        fakeRoot({
          '.ui-onboarding-step__actions button:not([disabled])': continueBtn,
        }),
        'notifications',
      ),
      continueBtn,
    );
  });
});

describe('the screens', () => {
  const markup = (name: string) => renderToStaticMarkup(stepStates[name]!.render());

  test('default: three rows, Allow… on two and a switch for login, one filled Continue', () => {
    const html = markup('permissions-default');
    for (const text of [
      'Microphone',
      'Notifications',
      'Open Aplos when you log in',
      'Skip for now',
    ])
      assert.ok(html.includes(text), text);
    assert.equal(html.match(/aria-label="Allow…/g)?.length, 2);
    assert.ok(html.includes('role="switch"'));
    assert.ok(html.includes('aria-label="Allow… Microphone"'), 'each Allow… names its row');
    assert.ok(html.includes('aria-label="Allow… Notifications"'));
    assert.ok(html.includes('Hold A to dictate to Ask, or R to dictate a reply.'));
    assert.ok(html.includes('Speech goes to Groq to become text.'));
    assert.ok(!html.includes(PERMISSIONS_COPY.addKey), 'with a key there is nothing to add');
  });

  test('no speech key: Voice needs one, and the step offers the AI step', () => {
    const html = markup('permissions-no-speech-key');
    assert.ok(html.includes(PERMISSIONS_COPY.noSpeechKey));
    assert.ok(html.includes(PERMISSIONS_COPY.addKey));
  });

  test('granted: Allowed and Asked, no Allow… left', () => {
    const html = markup('permissions-granted');
    assert.ok(html.includes('Allowed'));
    assert.ok(html.includes('Asked'));
    assert.ok(!html.includes('Allow…'));
  });

  test('denied: macOS blocked it, Open System Settings', () => {
    const html = markup('permissions-denied');
    assert.ok(html.includes('macOS has blocked the microphone.'));
    assert.ok(html.includes('Open System Settings'));
  });

  test('inline error renders calmly with Try again and no exclamation marks', () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      createElement(PermissionsStep, {
        chrome: { dashes: { step: 4, of: 6 }, connected: true, onBack: noop },
        state: {
          ...initialPermissions(),
          microphone: 'notDetermined',
          notifications: 'notDetermined',
          errors: {
            login: { text: loginMismatchLine(true), retryable: true, retryEnabled: true },
          },
        },
        speechKey: 'Groq',
        onAllow: noop,
        onOpenAtLogin: noop,
        onOpenSettings: noop,
        onAddKey: noop,
        onContinue: noop,
        onSkip: noop,
      }),
    );
    assert.ok(html.includes('data-notice="login"'));
    assert.ok(html.includes(loginMismatchLine(true)));
    assert.ok(html.includes('Try again'));
    assert.ok(!html.includes('!'));
  });
});
