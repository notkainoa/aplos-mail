/**
 * Step 4, Voice and permissions (DESIGN 7.11 step 4; onboarding-permissions.html default, granted). Microphone,
 * notifications and open at login as quiet rows, each its own plain choice; macOS is asked only on a yes
 * (`permissions.model.ts`). Continue and "Skip for now" go on, and Esc goes back to the AI step, without asking
 * anything. With no speech key the microphone row says Voice needs one, and "Add a speech key" goes back to the AI step.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, useSettings } from '../../data';
import type { AiProvider } from '../../data';
import { backFooter, type StepChrome, type StepKeys } from '../flow';
import { ChoiceRow, OnboardingStep } from '../../ui/onboarding';
import { ErrorLine } from '../../ui/list';
import type { StepButton } from '../../ui/props';
import { WindowNoticeLine } from '../WindowNotice';
import { Button } from '../../ui/buttons-keys';
import { Switch } from '../../ui/controls';
import {
  createPermissionsController,
  initialPermissions,
  microphoneDetail,
  notificationsDetail,
  PERMISSIONS_COPY,
  permissionsPortsFrom,
  speechKeyOf,
  type PermissionError,
  type PermissionKind,
  type PermissionsErrors,
  type PermissionsPorts,
  type PermissionsState,
  type RowState,
} from './permissions.model';

export interface PermissionsStepProps {
  readonly chrome: StepChrome;
  readonly state: PermissionsState;
  /** The provider Voice uses, by name, when it has a key ("Groq"); absent shows that Voice needs one once loaded. */
  readonly speechKey?: string;
  /** True while `Ai/providers` has not settled yet, so the step does not flash "Add a speech key". */
  readonly speechKeyLoading?: boolean;
  readonly onAllow: (kind: 'microphone' | 'notifications') => void;
  readonly onOpenAtLogin: (enabled: boolean) => void;
  readonly onOpenSettings: (pane: 'microphone' | 'notifications') => void;
  /** Back to the AI step for a speech key. */
  readonly onAddKey: () => void;
  readonly onContinue: () => void;
  readonly onSkip: () => void;
}

const dim = (text: string) => ({ status: { text, tone: 'dim' as const } });

const ROW_NAME = { microphone: 'Microphone', notifications: 'Notifications' } as const;

const NEXT_ROWS: Readonly<Record<'microphone' | 'notifications', readonly string[]>> = {
  microphone: ['onb-perm-notifications', 'onb-perm-login'],
  notifications: ['onb-perm-login'],
};

function hasRowButton(state: RowState): boolean {
  return state === 'unknown' || state === 'notDetermined' || state === 'denied';
}

/**
 * Predictable focus target when a row's Allow… button unmounts after becoming Allowed / Asked (DESIGN §11.2):
 * moves to the next interactive row control, or falls back to the step's primary Continue button.
 */
export function nextFocusAfterRow(
  stepRoot: ParentNode,
  kind: 'microphone' | 'notifications',
): HTMLElement | null {
  for (const id of NEXT_ROWS[kind]) {
    const control = stepRoot.querySelector<HTMLButtonElement>(`#${id} button:not([disabled])`);
    if (control) return control;
  }
  return (
    stepRoot.querySelector<HTMLButtonElement>(
      '.ui-onboarding-step__actions button:not([disabled])',
    ) ?? null
  );
}

function rowEnd(
  kind: 'microphone' | 'notifications',
  state: RowState,
  asking: boolean,
  props: Pick<PermissionsStepProps, 'onAllow' | 'onOpenSettings'>,
) {
  switch (state) {
    case 'granted':
      return { status: { text: 'Allowed', tone: 'ok' as const } };
    case 'asked':
      return dim('Asked');
    case 'unavailable':
      return dim('Not available here');
    case 'denied':
      return {
        ...dim('Turned off'),
        control: (
          <Button
            variant="text"
            size="sm"
            label="Open System Settings"
            ariaLabel={`Open System Settings, ${ROW_NAME[kind]}`}
            onPress={() => props.onOpenSettings(kind)}
          />
        ),
      };
    default:
      return {
        control: (
          <Button
            variant="text"
            size="sm"
            label="Allow…"
            ariaLabel={`Allow… ${ROW_NAME[kind]}`}
            busy={asking}
            onPress={() => props.onAllow(kind)}
          />
        ),
      };
  }
}

function loginEnd(openAtLogin: boolean | undefined, onChange: (enabled: boolean) => void) {
  if (openAtLogin === undefined) return dim('Not available here');
  return {
    control: (
      <Switch checked={openAtLogin} label="Open Aplos when you log in" onChange={onChange} />
    ),
  };
}

function stepActions(props: PermissionsStepProps): StepButton[] {
  const actions: StepButton[] = [
    {
      label: PERMISSIONS_COPY.continue,
      emphasis: 'filled',
      keys: 'Return',
      keyHint: 'always',
      onSelect: props.onContinue,
    },
    { label: PERMISSIONS_COPY.skip, emphasis: 'text', onSelect: props.onSkip },
  ];
  if (!props.speechKey && !props.speechKeyLoading)
    actions.push({ label: PERMISSIONS_COPY.addKey, emphasis: 'text', onSelect: props.onAddKey });
  return actions;
}

function firstErrorText(errors: PermissionsErrors): string | undefined {
  return errors.microphone?.text ?? errors.notifications?.text ?? errors.login?.text;
}

function RowError({
  kind,
  error,
  onRetry,
}: {
  readonly kind: PermissionKind;
  readonly error: PermissionError | undefined;
  readonly onRetry: () => void;
}) {
  if (!error) return null;
  return (
    <div className="onb-wide" data-notice={kind}>
      <ErrorLine
        kind="reason"
        text={error.text}
        retryable={error.retryable}
        placement="checklist"
        onAction={onRetry}
      />
    </div>
  );
}

export function PermissionsStep(props: PermissionsStepProps) {
  const { chrome, state } = props;
  const rowsRef = useRef<HTMLDivElement>(null);
  const prevRowStates = useRef({
    microphone: state.microphone,
    notifications: state.notifications,
  });

  useLayoutEffect(() => {
    const prev = prevRowStates.current;
    prevRowStates.current = { microphone: state.microphone, notifications: state.notifications };
    const unmounted: ('microphone' | 'notifications')[] = [];
    if (
      state.touched.microphone &&
      hasRowButton(prev.microphone) &&
      !hasRowButton(state.microphone)
    )
      unmounted.push('microphone');
    if (
      state.touched.notifications &&
      hasRowButton(prev.notifications) &&
      !hasRowButton(state.notifications)
    )
      unmounted.push('notifications');
    if (unmounted.length === 0) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const stepRoot =
      rowsRef.current?.closest('.ui-onboarding-step') ?? rowsRef.current?.parentElement;
    if (!stepRoot) return;
    const target = nextFocusAfterRow(stepRoot, unmounted[unmounted.length - 1]!);
    target?.focus();
  }, [
    state.microphone,
    state.notifications,
    state.touched.microphone,
    state.touched.notifications,
  ]);

  const announced = chrome.status ?? firstErrorText(state.errors);
  return (
    <OnboardingStep
      layout="step"
      title={PERMISSIONS_COPY.title}
      titleId="onb-title"
      lede={PERMISSIONS_COPY.lede}
      actions={stepActions(props)}
      footer={backFooter(chrome)}
      {...(chrome.onTryDemo ? { onTryDemo: chrome.onTryDemo } : {})}
      {...(announced ? { phaseStatus: announced } : {})}
    >
      <div className="onb-rows" role="group" aria-label="Permissions" ref={rowsRef}>
        <ChoiceRow
          id="onb-perm-microphone"
          role="static"
          icon="mic"
          label="Microphone"
          detail={microphoneDetail(props.speechKey, state.microphone, props.speechKeyLoading)}
          {...rowEnd('microphone', state.microphone, Boolean(state.asking.microphone), props)}
        />
        <RowError
          kind="microphone"
          error={state.errors.microphone}
          onRetry={() => props.onAllow('microphone')}
        />
        <ChoiceRow
          id="onb-perm-notifications"
          role="static"
          icon="bell"
          label="Notifications"
          detail={notificationsDetail(state.notifications)}
          {...rowEnd(
            'notifications',
            state.notifications,
            Boolean(state.asking.notifications),
            props,
          )}
        />
        <RowError
          kind="notifications"
          error={state.errors.notifications}
          onRetry={() => props.onAllow('notifications')}
        />
        <ChoiceRow
          id="onb-perm-login"
          role="static"
          icon="laptop"
          label="Open Aplos when you log in"
          detail={PERMISSIONS_COPY.login}
          {...loginEnd(state.openAtLogin, props.onOpenAtLogin)}
        />
        <RowError
          kind="login"
          error={state.errors.login}
          onRetry={() =>
            props.onOpenAtLogin(state.errors.login?.retryEnabled ?? !state.openAtLogin)
          }
        />
      </div>
      <WindowNoticeLine notice={chrome.notice} />
    </OnboardingStep>
  );
}

/* ---------- Container ---------- */

export const defaultPermissionsPorts: PermissionsPorts = permissionsPortsFrom(api);

export interface PermissionsContainerProps {
  readonly chrome: StepChrome;
  readonly bindKeys: (keys: StepKeys) => void;
  readonly onDone: () => void;
  readonly ports?: Partial<PermissionsPorts>;
}

export function PermissionsContainer({
  chrome,
  bindKeys,
  onDone,
  ports: given,
}: PermissionsContainerProps) {
  const [ports] = useState<PermissionsPorts>(() => ({ ...defaultPermissionsPorts, ...given }));
  const settings = useSettings();
  const liveRef = useRef(true);
  const [state, setState] = useState<PermissionsState>(initialPermissions);
  const [providers, setProviders] = useState<readonly AiProvider[] | undefined>(undefined);
  const [controller] = useState(() =>
    createPermissionsController(ports, next => {
      if (liveRef.current) setState(next);
    }),
  );

  useEffect(() => {
    liveRef.current = true;
    void controller.read();
    ports
      .providers()
      .then(out => {
        if (liveRef.current) setProviders(out.list);
      })
      .catch(() => {
        if (liveRef.current) setProviders([]);
      });
    return () => {
      liveRef.current = false;
    };
  }, [controller, ports]);

  useLayoutEffect(() =>
    bindKeys({
      focusKey: 'permissions',
      focus: { kind: 'button', label: PERMISSIONS_COPY.continue },
      main: onDone,
    }),
  );

  const speechKeyLoading = providers === undefined;
  const speechKey = speechKeyLoading
    ? undefined
    : speechKeyOf(providers, settings?.ai.features.voice.provider);
  return (
    <PermissionsStep
      chrome={chrome}
      state={state}
      speechKeyLoading={speechKeyLoading}
      {...(speechKey ? { speechKey } : {})}
      onAllow={kind => void controller.ask(kind)}
      onOpenAtLogin={enabled => void controller.setOpenAtLogin(enabled)}
      onOpenSettings={pane => void controller.openSettings(pane)}
      onAddKey={chrome.onBack}
      onContinue={onDone}
      onSkip={onDone}
    />
  );
}
