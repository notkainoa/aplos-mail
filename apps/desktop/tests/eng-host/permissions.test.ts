// The OS permissions port (main/permissions.ts): macOS is asked only on a yes, every read checks without a prompt,
// non-macOS production builds behave honestly without faking state, and test mode alone uses the fake.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  fakePermissions,
  macPermissions,
  nonMacPermissions,
  permissionMethod,
  selectPermissions,
  type MacApis,
} from '../../src/main/permissions';

/** Electron's calls, recorded: the microphone prompt, the login item and posted notifications. */
function fakeMac(onNotify?: (title: string, body: string) => void) {
  const calls: string[] = [];
  let mic = 'not-determined';
  let openAtLogin = false;
  const apis: MacApis = {
    systemPreferences: {
      getMediaAccessStatus: () => mic,
      askForMediaAccess: async () => {
        calls.push('askForMediaAccess');
        mic = 'granted';
        return true;
      },
    },
    app: {
      getLoginItemSettings: () => ({ openAtLogin }),
      setLoginItemSettings: ({ openAtLogin: on }) => {
        calls.push(`setLoginItemSettings:${on}`);
        openAtLogin = on;
      },
    },
    notify: (title, body) => {
      onNotify?.(title, body);
      calls.push(`notify:${title}`);
    },
  };
  return { apis, calls, os: macPermissions(apis) };
}

describe('macOS: asked only on a yes', () => {
  test('reads check without a prompt and change nothing', async () => {
    const { calls, os } = fakeMac();
    assert.deepEqual(await permissionMethod(os, 'system.microphone', { check: true }), {
      granted: false,
      status: 'not-determined',
    });
    assert.deepEqual(await permissionMethod(os, 'System/notifications', {}), { status: 'unknown' });
    assert.deepEqual(await permissionMethod(os, 'System/login', {}), { enabled: false });
    assert.deepEqual(calls, []);
  });

  test('yes to the microphone shows the macOS prompt', async () => {
    const { calls, os } = fakeMac();
    assert.deepEqual(await permissionMethod(os, 'system.microphone', {}), {
      granted: true,
      status: 'granted',
    });
    assert.deepEqual(calls, ['askForMediaAccess']);
  });

  test('system.microphone validates payload.check before touching macOS', async () => {
    const { calls, os } = fakeMac();
    for (const bad of ['true', 1, null, {}]) {
      await assert.rejects(
        permissionMethod(os, 'system.microphone', { check: bad }),
        /microphone access/,
      );
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(await permissionMethod(os, 'system.microphone', { check: false }), {
      granted: true,
      status: 'granted',
    });
    assert.deepEqual(calls, ['askForMediaAccess']);
  });

  test('yes to notifications posts one, which is how macOS asks', async () => {
    const { calls, os } = fakeMac();
    assert.equal(await permissionMethod(os, 'notification.test', {}), true);
    assert.deepEqual(calls, ['notify:Aplos Mail']);
  });

  test('open at login goes through setLoginItemSettings, both ways', async () => {
    const { calls, os } = fakeMac();
    assert.deepEqual(await permissionMethod(os, 'System/login', { enabled: true }), {
      enabled: true,
    });
    assert.deepEqual(await permissionMethod(os, 'system.login', { enabled: false }), {
      enabled: false,
    });
    assert.deepEqual(calls, ['setLoginItemSettings:true', 'setLoginItemSettings:false']);
  });

  test('a login value that is not a yes or no is refused before macOS hears of it', async () => {
    const { calls, os } = fakeMac();
    await assert.rejects(
      permissionMethod(os, 'System/login', { enabled: 'yes' }),
      /launch at login/,
    );
    await assert.rejects(permissionMethod(os, 'system.login', {}), /launch at login/);
    assert.deepEqual(calls, []);
  });

  test('other methods are left to the caller', async () => {
    const { os } = fakeMac();
    assert.equal(
      await permissionMethod(os, 'System/openSettings', { pane: 'microphone' }),
      undefined,
    );
  });
});

describe('non-macOS production builds', () => {
  test('never route to fakePermissions: microphone stays granted, login rejects as unavailable, notifications stay real', async () => {
    const { apis, calls } = fakeMac();
    const os = selectPermissions('linux', false, apis);
    assert.deepEqual(await permissionMethod(os, 'system.microphone', { check: true }), {
      granted: true,
      status: 'granted',
    });
    assert.deepEqual(await permissionMethod(os, 'system.microphone', {}), {
      granted: true,
      status: 'granted',
    });
    assert.deepEqual(await permissionMethod(os, 'System/notifications', {}), { status: 'unknown' });
    await assert.rejects(permissionMethod(os, 'System/login', {}), /not available/);
    await assert.rejects(permissionMethod(os, 'System/login', { enabled: true }), /not available/);
    await assert.rejects(permissionMethod(os, 'system.login', { enabled: true }), /not available/);
    assert.equal(await permissionMethod(os, 'notification.test', {}), true);
    assert.deepEqual(calls, ['notify:Aplos Mail']);
  });

  test('notification.test surfaces unsupported notifications honestly', async () => {
    const os = nonMacPermissions(() => {
      throw new Error('Desktop notifications are unavailable on this system.');
    });
    await assert.rejects(permissionMethod(os, 'notification.test', {}), /unavailable/);
    assert.deepEqual(await permissionMethod(os, 'System/notifications', {}), { status: 'unknown' });
  });
});

describe('the fake (test mode only)', () => {
  test('selectPermissions routes test mode to the fake on every platform', async () => {
    const { apis, calls } = fakeMac();
    const os = selectPermissions('darwin', true, apis);
    assert.deepEqual(await permissionMethod(os, 'system.microphone', { check: true }), {
      granted: false,
      status: 'not-determined',
    });
    assert.deepEqual(await permissionMethod(os, 'System/login', { enabled: true }), {
      enabled: true,
    });
    assert.deepEqual(calls, [], 'macOS APIs were never called in test mode');
  });

  test('starts with nothing asked, grants a yes, and records each one', async () => {
    const posted: string[] = [];
    const os = fakePermissions(title => void posted.push(title));
    assert.deepEqual(await os.microphone(false), { granted: false, status: 'not-determined' });
    assert.deepEqual(os.notifications(), { status: 'notDetermined' });
    assert.deepEqual(os.asked, []);
    assert.deepEqual(await os.microphone(true), { granted: true, status: 'granted' });
    os.notify('Aplos Mail', 'Notifications are ready.');
    assert.deepEqual(os.notifications(), { status: 'granted' });
    assert.deepEqual(os.login(true), { enabled: true });
    assert.deepEqual(os.login(), { enabled: true });
    assert.deepEqual(os.asked, ['microphone', 'notification:Aplos Mail', 'login:true']);
    assert.deepEqual(posted, ['Aplos Mail']);
  });

  test('if onNotify throws, notifications is NOT mutated to granted', () => {
    const os = fakePermissions(() => {
      throw new Error('Desktop notifications are unavailable on this system.');
    });
    assert.throws(() => os.notify('Aplos Mail', 'Notifications are ready.'), /unavailable/);
    assert.deepEqual(os.notifications(), { status: 'notDetermined' });
    assert.deepEqual(os.asked, []);
  });
});
