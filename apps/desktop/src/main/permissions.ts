/**
 * The OS permissions the onboarding step and Settings ask for: the microphone (Voice), notifications and open at login.
 * On macOS this is Electron's `systemPreferences`, a posted notification and `app.setLoginItemSettings`. Non-macOS
 * production builds keep microphone available, post real desktop notifications, and report open at login as
 * unavailable. Test mode (`isTest`) alone uses `fakePermissions`, which shows no OS dialog and changes nothing
 * system-wide. The OS is asked only when the owner says yes: every read here checks without a prompt.
 */

export type NotificationStatus = 'granted' | 'denied' | 'notDetermined' | 'unknown';

export interface OsPermissions {
  /** `ask` false checks without a prompt; true shows the macOS microphone prompt once. */
  microphone(ask: boolean): Promise<{ granted: boolean; status: string }>;
  notifications(): { status: NotificationStatus };
  /** Posting one notification is how macOS asks for permission the first time. */
  notify(title: string, body: string): void;
  /** `enabled` absent reads the setting; present sets it. */
  login(enabled?: boolean): { enabled: boolean };
}

/** The Electron calls the macOS port uses, passed in so this file loads without Electron. */
export interface MacApis {
  readonly systemPreferences: {
    getMediaAccessStatus(media: 'microphone'): string;
    askForMediaAccess(media: 'microphone'): Promise<boolean>;
  };
  readonly app: {
    getLoginItemSettings(): { openAtLogin: boolean };
    setLoginItemSettings(settings: { openAtLogin: boolean }): void;
  };
  readonly notify: (title: string, body: string) => void;
}

export function macPermissions(apis: MacApis): OsPermissions {
  return {
    async microphone(ask) {
      if (ask) await apis.systemPreferences.askForMediaAccess('microphone');
      const status = apis.systemPreferences.getMediaAccessStatus('microphone');
      return { granted: status === 'granted', status };
    },
    // Electron's main process cannot read the macOS notification permission, so the honest answer is "unknown".
    notifications: () => ({ status: 'unknown' }),
    notify: apis.notify,
    login(enabled) {
      if (enabled !== undefined) apis.app.setLoginItemSettings({ openAtLogin: enabled });
      return { enabled: apis.app.getLoginItemSettings().openAtLogin };
    },
  };
}

/**
 * Non-macOS production builds: microphone stays available (matching Electron on Linux/Windows), notifications go
 * through the real `notify` implementation, and open at login rejects cleanly as unavailable rather than faking state.
 */
export function nonMacPermissions(notify: (title: string, body: string) => void): OsPermissions {
  return {
    microphone: async () => ({ granted: true, status: 'granted' }),
    notifications: () => ({ status: 'unknown' }),
    notify,
    login() {
      throw new Error('Open at login is not available on this platform.');
    },
  };
}

/** What the fake was asked: each OS prompt a yes would have shown, each posted notification, each login change. */
export interface FakePermissions extends OsPermissions {
  readonly asked: readonly string[];
}

/**
 * Test mode only: nothing asked yet, a yes is granted, and nothing changes system-wide. `onNotify` runs before
 * mutating state so a rejected notification never marks notifications as granted.
 */
export function fakePermissions(onNotify?: (title: string, body: string) => void): FakePermissions {
  const asked: string[] = [];
  let microphone = 'not-determined';
  let notifications: NotificationStatus = 'notDetermined';
  let openAtLogin = false;
  return {
    asked,
    async microphone(ask) {
      if (ask) {
        asked.push('microphone');
        microphone = 'granted';
      }
      return { granted: microphone === 'granted', status: microphone };
    },
    notifications: () => ({ status: notifications }),
    notify(title, body) {
      onNotify?.(title, body);
      asked.push(`notification:${title}`);
      notifications = 'granted';
    },
    login(enabled) {
      if (enabled !== undefined) {
        asked.push(`login:${enabled}`);
        openAtLogin = enabled;
      }
      return { enabled: openAtLogin };
    },
  };
}

/** Picks the right OS permissions port: test mode uses the fake, macOS uses Electron APIs, others use non-macOS production. */
export function selectPermissions(
  platform: NodeJS.Platform,
  testMode: boolean,
  apis: MacApis,
): OsPermissions {
  if (testMode) return fakePermissions(apis.notify);
  if (platform === 'darwin') return macPermissions(apis);
  return nonMacPermissions(apis.notify);
}

/** The permission methods main answers on `aplos:invoke`; anything else is `undefined`, for the caller to answer. */
export async function permissionMethod(
  os: OsPermissions,
  method: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  if (method === 'System/login' || method === 'system.login') {
    const { enabled } = payload;
    if (method === 'system.login' && typeof enabled !== 'boolean')
      throw new Error('Choose whether to launch at login.');
    if (enabled !== undefined && typeof enabled !== 'boolean')
      throw new Error('Choose whether to launch at login.');
    return os.login(enabled);
  }
  if (method === 'System/notifications') return os.notifications();
  if (method === 'notification.test') {
    os.notify('Aplos Mail', 'Notifications are ready.');
    return true;
  }
  if (method === 'system.microphone') {
    if (payload.check !== undefined && typeof payload.check !== 'boolean')
      throw new Error('Choose whether to check or ask for microphone access.');
    return os.microphone(payload.check !== true);
  }
  return undefined;
}
