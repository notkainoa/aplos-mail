/**
 * The Voice and permissions step (DESIGN 7.11 step 4; onboarding-permissions.html default, granted). Pure: no React.
 * Microphone (for Voice), notifications and open at login, each its own plain choice. Reading a row checks without a
 * prompt; macOS is asked only when the owner says yes to that row. Skip and Esc ask nothing and write nothing.
 */
import type { AiProvider, Input, Output } from '../../data';
import type { DataApi } from '../../data/data-api';

/** A row as it shows: not read yet, not asked yet, allowed, blocked, asked (macOS gives no answer back), or unavailable. */
export type RowState = 'unknown' | 'notDetermined' | 'granted' | 'denied' | 'asked' | 'unavailable';

export type PermissionKind = 'microphone' | 'notifications' | 'login';

/** Which rows currently have an OS or settings request in flight. */
export interface PermissionsAsking {
  readonly microphone?: boolean;
  readonly notifications?: boolean;
  readonly login?: boolean;
}

/** Rows the owner has already interacted with; a late initial read never overwrites them. */
export interface PermissionsTouched {
  readonly microphone?: boolean;
  readonly notifications?: boolean;
  readonly login?: boolean;
}

/** A calm inline plain-English error for one row (DESIGN 10: no exclamation marks). */
export interface PermissionError {
  readonly text: string;
  readonly retryable: boolean;
  /** For open-at-login failures, the requested state that Retry attempts again. */
  readonly retryEnabled?: boolean;
}

export interface PermissionsErrors {
  readonly microphone?: PermissionError;
  readonly notifications?: PermissionError;
  readonly login?: PermissionError;
}

export interface PermissionsState {
  readonly microphone: RowState;
  readonly notifications: RowState;
  /** Open at login; `undefined` while main cannot say (the row reads "Not available here"). */
  readonly openAtLogin: boolean | undefined;
  /** Per-row in-flight state so one row never clears or blocks another. */
  readonly asking: PermissionsAsking;
  /** Rows the owner already clicked or toggled. */
  readonly touched: PermissionsTouched;
  /** Per-row inline error notices. */
  readonly errors: PermissionsErrors;
}

export const initialPermissions = (): PermissionsState => ({
  microphone: 'unknown',
  notifications: 'unknown',
  openAtLogin: false,
  asking: {},
  touched: {},
  errors: {},
});

export type PermissionsEvent =
  /** The rows as main read them, without a prompt. */
  | {
      readonly type: 'read';
      readonly microphone: RowState;
      readonly notifications: RowState;
      readonly openAtLogin: boolean | undefined;
    }
  | { readonly type: 'asking'; readonly kind: PermissionKind }
  /** The answer to a yes; may carry a notice when the OS kept another state. */
  | {
      readonly type: 'answered';
      readonly kind: 'microphone' | 'notifications';
      readonly state: RowState;
      readonly error?: PermissionError;
    }
  | {
      readonly type: 'answered';
      readonly kind: 'login';
      readonly enabled: boolean;
      readonly error?: PermissionError;
    }
  | { readonly type: 'failed'; readonly kind: PermissionKind; readonly error: PermissionError };

function withoutKey<T extends object>(record: T, key: PermissionKind): T {
  const copy = { ...record };
  delete (copy as Record<string, unknown>)[key];
  return copy;
}

function withError(
  errors: PermissionsErrors,
  kind: PermissionKind,
  error: PermissionError | undefined,
): PermissionsErrors {
  if (!error) return withoutKey(errors, kind);
  return { ...errors, [kind]: error };
}

export function reducePermissions(
  state: PermissionsState,
  event: PermissionsEvent,
): PermissionsState {
  switch (event.type) {
    case 'read':
      return {
        ...state,
        microphone: state.touched.microphone ? state.microphone : event.microphone,
        notifications: state.touched.notifications ? state.notifications : event.notifications,
        openAtLogin: state.touched.login ? state.openAtLogin : event.openAtLogin,
      };
    case 'asking':
      return {
        ...state,
        asking: { ...state.asking, [event.kind]: true },
        touched: { ...state.touched, [event.kind]: true },
        errors: withoutKey(state.errors, event.kind),
      };
    case 'answered': {
      const asking = withoutKey(state.asking, event.kind);
      const touched = { ...state.touched, [event.kind]: true };
      const errors = withError(state.errors, event.kind, event.error);
      if (event.kind === 'login') {
        return { ...state, openAtLogin: event.enabled, asking, touched, errors };
      }
      return { ...state, [event.kind]: event.state, asking, touched, errors };
    }
    case 'failed':
      return {
        ...state,
        asking: withoutKey(state.asking, event.kind),
        touched: { ...state.touched, [event.kind]: true },
        errors: withError(state.errors, event.kind, event.error),
      };
  }
}

/* ---------- Main's answers → rows ---------- */

/** macOS's microphone status words → the row. */
export function micState(out: Output<'System/microphone'>): RowState {
  if (out.granted) return 'granted';
  if (out.status === 'denied' || out.status === 'restricted') return 'denied';
  if (out.status === 'not-determined' || out.status === 'notDetermined') return 'notDetermined';
  return 'unknown';
}

/** `unknown` after a yes means macOS was asked and does not tell main the answer. */
export function notificationState(out: Output<'System/notifications'>, asked = false): RowState {
  switch (out.status) {
    case 'granted':
      return 'granted';
    case 'denied':
      return 'denied';
    case 'notDetermined':
      return 'notDetermined';
    default:
      return asked ? 'asked' : 'unknown';
  }
}

/* ---------- Ports ---------- */

/** Main's permission calls and the provider table (for the speech key). */
export interface PermissionsPorts {
  microphone(input: Input<'System/microphone'>): Promise<Output<'System/microphone'>>;
  notifications(): Promise<Output<'System/notifications'>>;
  /** Posting one notification is how macOS asks for permission the first time. */
  notificationTest(): Promise<unknown>;
  login(input: Input<'System/login'>): Promise<Output<'System/login'>>;
  openSettings(input: Input<'System/openSettings'>): Promise<unknown>;
  providers(): Promise<Output<'Ai/providers'>>;
  /** Settings → General's "Open Aplos when you log in" follows what the step set. */
  setSettings(patch: Input<'Settings/set'>['patch']): Promise<unknown>;
}

/** The part of the data API the step reads and writes. */
export interface PermissionsApi {
  readonly system: Pick<
    DataApi['system'],
    'microphone' | 'notifications' | 'login' | 'openSettings'
  >;
  readonly notification: Pick<DataApi['notification'], 'test'>;
  readonly ai: Pick<DataApi['ai'], 'providers'>;
  readonly settings: Pick<DataApi['settings'], 'set'>;
}

export function permissionsPortsFrom(data: PermissionsApi): PermissionsPorts {
  return {
    microphone: input => data.system.microphone(input),
    notifications: () => data.system.notifications({}),
    notificationTest: () => data.notification.test({}),
    login: input => data.system.login(input),
    openSettings: input => data.system.openSettings(input),
    providers: () => data.ai.providers({}),
    setSettings: patch => data.settings.set({ patch }),
  };
}

/** Reads every row without a prompt; a row main cannot read says "Not available here". */
export async function readRows(ports: PermissionsPorts): Promise<PermissionsEvent> {
  const [microphone, notifications, login] = await Promise.allSettled([
    ports.microphone({ check: true }),
    ports.notifications(),
    ports.login({}),
  ]);
  return {
    type: 'read',
    microphone: microphone.status === 'fulfilled' ? micState(microphone.value) : 'unavailable',
    notifications:
      notifications.status === 'fulfilled' ? notificationState(notifications.value) : 'unavailable',
    openAtLogin: login.status === 'fulfilled' ? login.value.enabled : undefined,
  };
}

async function answerMicrophone(ports: PermissionsPorts): Promise<PermissionsEvent> {
  try {
    return {
      type: 'answered',
      kind: 'microphone',
      state: micState(await ports.microphone({})),
    };
  } catch {
    return {
      type: 'failed',
      kind: 'microphone',
      error: { text: PERMISSIONS_COPY.micFailed, retryable: true },
    };
  }
}

async function answerNotifications(ports: PermissionsPorts): Promise<PermissionsEvent> {
  try {
    await ports.notificationTest();
  } catch {
    return {
      type: 'failed',
      kind: 'notifications',
      error: { text: PERMISSIONS_COPY.notificationsFailed, retryable: true },
    };
  }
  try {
    return {
      type: 'answered',
      kind: 'notifications',
      state: notificationState(await ports.notifications(), true),
    };
  } catch {
    return { type: 'answered', kind: 'notifications', state: 'asked' };
  }
}

async function tryRollbackLogin(ports: PermissionsPorts, prior: boolean): Promise<boolean> {
  try {
    return (await ports.login({ enabled: prior })).enabled === prior;
  } catch {
    return false;
  }
}

/**
 * Open-at-login toggle parity with Settings (`screens/settings/openAtLogin.ts`):
 * calls `System/login` first, then persists macOS's answer via `Settings/set`. If `Settings/set` fails after macOS
 * actually changed, attempts rollback and checks that macOS returned to `prior`; reports any refusal, failure or
 * mismatch honestly with Retry.
 */
async function answerLogin(
  ports: PermissionsPorts,
  enabled: boolean,
  prior: boolean,
): Promise<PermissionsEvent> {
  let answer: boolean;
  try {
    answer = (await ports.login({ enabled })).enabled;
  } catch {
    return {
      type: 'failed',
      kind: 'login',
      error: { text: PERMISSIONS_COPY.loginFailed, retryable: true, retryEnabled: enabled },
    };
  }

  try {
    await ports.setSettings({ host: { openAtLogin: answer } });
  } catch {
    const rolledBack = answer === prior ? true : await tryRollbackLogin(ports, prior);
    return {
      type: 'failed',
      kind: 'login',
      error: {
        text: rolledBack ? PERMISSIONS_COPY.loginSaveFailed : loginMismatchLine(answer),
        retryable: true,
        retryEnabled: enabled,
      },
    };
  }

  if (answer !== enabled) {
    return {
      type: 'answered',
      kind: 'login',
      enabled: answer,
      error: { text: loginRefusedLine(answer), retryable: true, retryEnabled: enabled },
    };
  }

  return { type: 'answered', kind: 'login', enabled: answer };
}

/** The owner said yes to one row (or switched open at login): only now is the OS asked. */
export async function answerYes(
  ports: PermissionsPorts,
  kind: PermissionKind,
  enabled = true,
  prior = !enabled,
): Promise<PermissionsEvent> {
  if (kind === 'microphone') return answerMicrophone(ports);
  if (kind === 'notifications') return answerNotifications(ports);
  return answerLogin(ports, enabled, prior);
}

/** Per-row serialized controller: blocks overlapping calls on the same row and captures `prior` for login rollback. */
export interface PermissionsController {
  state(): PermissionsState;
  read(): Promise<void>;
  ask(kind: 'microphone' | 'notifications'): Promise<boolean>;
  setOpenAtLogin(enabled: boolean): Promise<boolean>;
  openSettings(pane: 'microphone' | 'notifications'): Promise<boolean>;
  dispose(): void;
}

export function createPermissionsController(
  ports: PermissionsPorts,
  onState: (state: PermissionsState) => void = () => {},
): PermissionsController {
  let current = initialPermissions();
  let disposed = false;
  const inFlight: Partial<Record<PermissionKind, boolean>> = {};

  const emit = (event: PermissionsEvent) => {
    if (disposed) return;
    current = reducePermissions(current, event);
    onState(current);
  };

  return {
    state: () => current,
    async read() {
      const event = await readRows(ports);
      emit(event);
    },
    async ask(kind) {
      if (inFlight[kind]) return false;
      inFlight[kind] = true;
      emit({ type: 'asking', kind });
      try {
        const event = await answerYes(ports, kind);
        emit(event);
        return event.type === 'answered' && event.error === undefined;
      } finally {
        inFlight[kind] = false;
      }
    },
    async setOpenAtLogin(enabled) {
      if (inFlight.login || current.openAtLogin === undefined) return false;
      const prior = current.openAtLogin;
      inFlight.login = true;
      emit({ type: 'asking', kind: 'login' });
      try {
        const event = await answerYes(ports, 'login', enabled, prior);
        emit(event);
        return event.type === 'answered' && event.error === undefined;
      } finally {
        inFlight.login = false;
      }
    },
    async openSettings(pane) {
      try {
        await ports.openSettings({ pane });
        return true;
      } catch {
        emit({
          type: 'failed',
          kind: pane,
          error: { text: PERMISSIONS_COPY.openSettingsFailed, retryable: false },
        });
        return false;
      }
    },
    dispose() {
      disposed = true;
    },
  };
}

/* ---------- Voice's speech key ---------- */

const SPEECH_NAMES: Readonly<Record<string, string>> = { groq: 'Groq', openai: 'OpenAI' };

/** The provider Voice turns speech into text with, by name, when it has a key; otherwise `undefined`. */
export function speechKeyOf(
  providers: readonly AiProvider[] | undefined,
  voiceProvider: string | undefined,
): string | undefined {
  const id = voiceProvider ?? 'groq';
  const name = SPEECH_NAMES[id];
  const row = providers?.find(p => p.id === id);
  return name && row && row.keySource !== 'none' ? name : undefined;
}

/* ---------- Copy (DESIGN 10) ---------- */

export const PERMISSIONS_COPY = {
  title: 'Voice and permissions',
  lede: 'Each of these is optional. Aplos works without them, and you can change any of them later in Settings.',
  hold: 'Hold A to dictate to Ask, or R to dictate a reply.',
  noSpeechKey: 'Voice needs a Groq or OpenAI key to turn speech into text. Add one in the AI step.',
  addKey: 'Add a speech key',
  notifications: 'Only for mail that reaches Home. Newsletters and receipts stay quiet.',
  login: 'Your mail is ready when you sit down.',
  micDenied:
    'macOS has blocked the microphone. Turn it on for Aplos in System Settings, under Privacy & Security.',
  notificationsDenied:
    'macOS has blocked notifications. Turn them on for Aplos in System Settings, under Notifications.',
  micFailed:
    'Couldn’t ask macOS for microphone access. Aplos works without it, or you can try again.',
  notificationsFailed:
    'Couldn’t send a test notification. You can turn notifications on later in System Settings.',
  loginFailed: 'Couldn’t change open at login. Your setting was not changed.',
  loginSaveFailed: 'Couldn’t save open at login. Your setting was not changed.',
  openSettingsFailed: 'Couldn’t open System Settings. Open it from the Apple menu to change this.',
  continue: 'Continue',
  skip: 'Skip for now',
} as const;

export function loginRefusedLine(actual: boolean): string {
  return `macOS kept open at login ${actual ? 'on' : 'off'}. You can change it in System Settings, under General.`;
}

export function loginMismatchLine(actual: boolean): string {
  return `macOS set open at login to ${actual ? 'on' : 'off'}, but Aplos could not save it. Try again to match them.`;
}

/** The microphone row's line: what holding A and R do, then where speech goes, or that Voice needs a key. */
export function microphoneDetail(
  speechKey: string | undefined,
  state: RowState,
  loading = false,
): string {
  const speech = loading
    ? ''
    : speechKey
      ? ` Speech goes to ${speechKey} to become text.`
      : ` ${PERMISSIONS_COPY.noSpeechKey}`;
  const denied = state === 'denied' ? ` ${PERMISSIONS_COPY.micDenied}` : '';
  return `${PERMISSIONS_COPY.hold}${speech}${denied}`;
}

export function notificationsDetail(state: RowState): string {
  return state === 'denied'
    ? `${PERMISSIONS_COPY.notifications} ${PERMISSIONS_COPY.notificationsDenied}`
    : PERMISSIONS_COPY.notifications;
}
