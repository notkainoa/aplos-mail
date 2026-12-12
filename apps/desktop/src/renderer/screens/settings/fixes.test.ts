// Regression tests for the third review of the Settings screen: the leave() guard around a saved key's post-save
// work, the queue reload being best-effort, and Retry re-pushing the optimistic overlay. The anchor effect's pure
// decision is covered in screens.test.tsx.
// Run: npx tsx --test 'src/renderer/screens/settings/**/*.test.{ts,tsx}'   (from apps/desktop)
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createController } from './controller';
import type { SettingsApiPort, SettingsData, SettingsHost, WriteFailure } from './ports';
import { actThenList, mergePatch } from './settings.model';
import { INITIAL_VIEW, type SettingsView } from './view';
import {
  ALEX,
  baseSettings,
  consent,
  models,
  NOW,
  providers,
  queue,
  session,
  usage,
} from './preview/fixtures';
import type { SettingsPatch } from '../../data';

const dataAt = (over: Partial<SettingsData> = {}): SettingsData => ({
  settings: baseSettings(),
  accounts: [ALEX],
  session: session(),
  consent: consent(),
  now: NOW,
  providers: providers(),
  models: models(),
  usage: usage(),
  listener: { enabled: false },
  clients: [],
  queue: queue(),
  ...over,
});

function harness(
  over: {
    ports?: Partial<SettingsApiPort>;
    data?: Partial<SettingsData>;
    host?: SettingsHost;
  } = {},
) {
  let view: SettingsView = { ...INITIAL_VIEW };
  let data: SettingsData = dataAt(over.data);
  const overlays: (SettingsPatch | null)[] = [];
  const failures: (WriteFailure | null)[] = [];
  const actions = createController({
    ports: (over.ports ?? {}) as SettingsApiPort,
    host: over.host ?? {},
    data: () => data,
    view: () => view,
    setView: patch => {
      view = { ...view, ...patch };
    },
    setData: patch => {
      data = { ...data, ...patch };
    },
    overlay: patch => void overlays.push(patch),
    accountOverlay: () => {},
    fail: failure => void failures.push(failure),
  });
  return { actions, view: () => view, data: () => data, overlays, failures };
}

function loginHarness(
  systemLogin: (enabled: boolean) => Promise<{ enabled: boolean }>,
  options: {
    openAtLogin?: boolean;
    settingsSet?: (patch: SettingsPatch) => Promise<void>;
  } = {},
) {
  let view: SettingsView = { ...INITIAL_VIEW };
  const initial = baseSettings();
  let data: SettingsData = dataAt({
    settings: {
      ...initial,
      host: { ...initial.host, openAtLogin: options.openAtLogin ?? false },
    },
  });
  const settingsWrites: SettingsPatch[] = [];
  const overlays: (SettingsPatch | null)[] = [];
  const failures: (WriteFailure | null)[] = [];
  const actions = createController({
    ports: {
      systemLogin,
      settingsSet: async (patch: SettingsPatch) => {
        settingsWrites.push(patch);
        if (options.settingsSet) {
          await options.settingsSet(patch);
        }
        data = { ...data, settings: mergePatch(data.settings, patch) };
      },
    } as unknown as SettingsApiPort,
    host: {},
    data: () => data,
    view: () => view,
    setView: patch => {
      view = { ...view, ...patch };
    },
    setData: patch => {
      data = { ...data, ...patch };
    },
    overlay: patch => void overlays.push(patch),
    accountOverlay: () => {},
    fail: failure => void failures.push(failure),
    failure: () => failures.at(-1) ?? null,
  });
  return { actions, view: () => view, data: () => data, overlays, failures, settingsWrites };
}

describe('ui-settings: third review fixes', () => {
  test('ai.key.leaveMidSave – leaving while the key saves skips the refresh and the post-save test', async () => {
    let resolveSet!: () => void;
    const calls: string[] = [];
    const h = harness({
      ports: {
        aiSetKey: () =>
          new Promise<void>(r => {
            resolveSet = r;
          }),
        loadProviders: async () => void calls.push('loadProviders'),
        aiTestKey: async p => {
          calls.push(`test:${p}`);
          return { ok: true, ms: 10 };
        },
      },
    });
    const pending = h.actions.submitKey('groq', 'k');
    h.actions.leave();
    resolveSet();
    assert.equal(await pending, true, 'the save itself still counts');
    assert.deepEqual(calls, [], 'no refresh or test runs after the page was left');
    assert.deepEqual(h.view().testing, {}, 'no test state appears after leave');
  });

  test('help.queue.reload – a failed reload after a successful action is best-effort, not a failure line', async () => {
    const calls: string[] = [];
    const wrapped = harness({
      ports: {
        queueRetry: async id => {
          const next = await actThenList(
            async () => void calls.push(`retry:${id}`),
            async () => {
              throw new Error('list down');
            },
          );
          assert.equal(next, undefined, 'the reload result is dropped');
        },
      },
    });
    await wrapped.actions.retryQueueItem('q-op');
    assert.deepEqual(calls, ['retry:q-op']);
    assert.equal(wrapped.failures.at(-1), null, 'the action succeeded, so no failure line');
    // The action's own rejection still propagates, so Retry means the write.
    await assert.rejects(
      actThenList(
        async () => {
          throw new Error('retry refused');
        },
        async () => [],
      ),
    );
    assert.deepEqual(
      await actThenList(
        async () => {},
        async () => queue(),
      ),
      queue(),
    );
  });

  test('overlay.retry – Retry on a rejected write pushes the optimistic patch again', async () => {
    let attempts = 0;
    let finish!: () => void;
    const h = harness({
      ports: {
        settingsSet: () => {
          attempts += 1;
          if (attempts === 1) return Promise.reject(new Error('rejected'));
          return new Promise<void>(r => {
            finish = r;
          });
        },
      },
    });
    assert.equal(await h.actions.set({ ui: { singleKeys: false } }), false);
    assert.equal(h.overlays.at(-1), null, 'the refusal took the patch down');
    const lines = h.failures.length;
    h.failures.at(-1)!.retry?.();
    assert.deepEqual(
      h.overlays.at(-1),
      { ui: { singleKeys: false } },
      'Retry moves the control at once',
    );
    finish();
    await new Promise(r => setTimeout(r, 0));
    assert.equal(h.overlays.at(-1), null);
    assert.equal(h.failures.at(-1), null, 'the retry cleared the line');
    assert.equal(h.failures.length, lines + 1);
  });

  test('general.openAtLogin – the switch calls System/login and saves its answer on and off', async () => {
    const calls: boolean[] = [];
    const h = loginHarness(async enabled => {
      calls.push(enabled);
      return { enabled };
    });
    assert.equal(await h.actions.setOpenAtLogin(true), true);
    assert.equal(h.data().settings.host.openAtLogin, true);
    assert.equal(await h.actions.setOpenAtLogin(false), true);
    assert.equal(h.data().settings.host.openAtLogin, false);
    assert.deepEqual(calls, [true, false]);
    assert.deepEqual(h.settingsWrites, [
      { host: { openAtLogin: true } },
      { host: { openAtLogin: false } },
    ]);
  });

  test('general.openAtLogin.rejected – a rejected System/login writes nothing and offers Retry', async () => {
    let attempts = 0;
    const h = loginHarness(async enabled => {
      attempts += 1;
      if (attempts === 1) throw new Error('macOS refused');
      return { enabled };
    });
    assert.equal(await h.actions.setOpenAtLogin(true), false);
    assert.deepEqual(h.settingsWrites, []);
    assert.equal(h.data().settings.host.openAtLogin, false);
    assert.equal(h.failures.at(-1)?.op, 'change open at login');
    assert.ok(h.failures.at(-1)?.retry);
    h.failures.at(-1)!.retry?.();
    await new Promise(r => setTimeout(r, 0));
    assert.equal(h.data().settings.host.openAtLogin, true);
    assert.equal(h.failures.at(-1), null, 'Retry ran System/login and cleared the failure line');
  });

  test('general.openAtLogin.refused – an OS answer of off is saved instead of the requested on', async () => {
    const h = loginHarness(async () => ({ enabled: false }));
    assert.equal(await h.actions.setOpenAtLogin(true), true);
    assert.deepEqual(h.settingsWrites, [{ host: { openAtLogin: false } }]);
    assert.equal(h.data().settings.host.openAtLogin, false);
    assert.equal(h.failures.at(-1), null, 'the write succeeded; the switch simply stays off');
  });

  test('general.openAtLogin.settingsWriteFailed – rolls back macOS login state, restores switch, and retries both', async () => {
    const loginCalls: boolean[] = [];
    let writeAttempts = 0;
    const h = loginHarness(
      async enabled => {
        loginCalls.push(enabled);
        return { enabled };
      },
      {
        settingsSet: async () => {
          writeAttempts += 1;
          if (writeAttempts === 1) throw new Error('settings store refused');
        },
      },
    );
    assert.equal(await h.actions.setOpenAtLogin(true), false);
    assert.deepEqual(
      loginCalls,
      [true, false],
      'macOS state rolled back after Settings/set failed',
    );
    assert.equal(h.data().settings.host.openAtLogin, false);
    assert.equal(h.overlays.at(-1), null, 'overlay dropped after failure');
    assert.equal(h.failures.at(-1)?.op, 'change open at login');
    assert.equal(
      h.failures.at(-1)?.line,
      undefined,
      'clean rollback uses the standard failure line',
    );
    assert.ok(h.failures.at(-1)?.retry);

    h.failures.at(-1)!.retry?.();
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(loginCalls, [true, false, true], 'Retry re-applied macOS login state');
    assert.equal(h.data().settings.host.openAtLogin, true);
    assert.equal(h.overlays.at(-1), null);
    assert.equal(h.failures.at(-1), null, 'Retry cleared the failure line');
  });

  test('general.openAtLogin.rollbackFailed – reports honest mismatch line when rollback also rejects', async () => {
    const loginCalls: boolean[] = [];
    const h = loginHarness(
      async enabled => {
        loginCalls.push(enabled);
        if (!enabled) throw new Error('rollback refused');
        return { enabled };
      },
      {
        settingsSet: async () => {
          throw new Error('settings store refused');
        },
      },
    );
    assert.equal(await h.actions.setOpenAtLogin(true), false);
    assert.deepEqual(loginCalls, [true, false]);
    assert.equal(h.data().settings.host.openAtLogin, false);
    assert.equal(h.overlays.at(-1), null);
    assert.match(h.failures.at(-1)?.line ?? '', /macOS set open at login to on/i);
    assert.ok(h.failures.at(-1)?.retry);
  });

  test('general.openAtLogin.serial – ignores overlapping calls while one is in flight', async () => {
    let finish!: (value: { enabled: boolean }) => void;
    const loginCalls: boolean[] = [];
    const h = loginHarness(enabled => {
      loginCalls.push(enabled);
      return new Promise<{ enabled: boolean }>(resolve => {
        finish = resolve;
      });
    });
    const first = h.actions.setOpenAtLogin(true);
    const second = h.actions.setOpenAtLogin(false);
    assert.equal(await second, false);
    finish({ enabled: true });
    assert.equal(await first, true);
    assert.deepEqual(loginCalls, [true]);
  });

  test('ai.consent.sorting – allowBackground binds to the cloud/changed Sorting provider when Summaries is local or unchanged', async () => {
    const grants: { version: number; provider: string; model: string }[] = [];
    const base = baseSettings();
    const ollama = { provider: 'ollama', model: 'llama3.2:3b' };
    const openai = { provider: 'openai', model: 'gpt-5-mini' };
    const h = harness({
      data: {
        settings: {
          ...base,
          ai: {
            ...base.ai,
            features: {
              ...base.ai.features,
              summaries: ollama,
              plans: ollama,
              drafts: ollama,
              sorting: openai,
            },
          },
        },
        consent: consent({
          granted: true,
          currentVersion: 3,
          needsReconsent: true,
          provider: 'ollama',
          model: 'llama3.2:3b',
        }),
      },
      ports: {
        consentGrant: async args => {
          grants.push(args);
        },
        settingsSet: async () => {},
      },
    });
    await h.actions.allowBackground();
    assert.deepEqual(grants, [{ version: 3, provider: 'openai', model: 'gpt-5-mini' }]);
  });
});
