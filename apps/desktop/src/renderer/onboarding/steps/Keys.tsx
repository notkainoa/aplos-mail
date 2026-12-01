/**
 * Step 5, the keys (RETHINK Part 5; DESIGN 7.12's drill, promoted to its own step). The practice letters are the
 * first-sync drill's invented letters: J and K move, Space runs the suggestion, E marks Done, A asks. Nothing real
 * changes. The drill's keys reach it through the registry's `drill` context; Return finishes setup, Esc goes back.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CommandHandlers, CommandId, Registry } from '../../commands';
import { OnboardingStep } from '../../ui/onboarding';
import type { StepButton } from '../../ui/props';
import { backFooter, MAIN_LABEL, type StepChrome, type StepKeys } from '../flow';
import { Drill } from '../firstSync/Drill';
import {
  DRILL_LIST_ID,
  DRILL_START,
  drillPick,
  drillReduce,
  type DrillKey,
  type DrillState,
} from '../firstSync/drill.model';
import { WindowNoticeLine } from '../WindowNotice';
if (import.meta.env) void import('../firstSync/firstSync.css');

export const KEYS_COPY = {
  title: 'One key for each action',
  lede: 'Try them on these practice letters. Nothing real changes. Press ? in Aplos any time to see every key.',
} as const;

export interface KeysStepProps {
  readonly chrome: StepChrome;
  readonly drill: DrillState;
  readonly now: number;
  readonly registry?: Registry;
  readonly onKey: (key: DrillKey) => void;
  readonly onPick: (index: number) => void;
  readonly onFinish: () => void;
}

/** Finish setup is the step's one filled button once the drill is done; before that the letter's suggestion is. */
function finishButton(done: boolean, onFinish: () => void): StepButton {
  return done
    ? {
        label: MAIN_LABEL.keys,
        emphasis: 'filled',
        keys: 'Return',
        keyHint: 'always',
        onSelect: onFinish,
      }
    : { label: MAIN_LABEL.keys, emphasis: 'text', keys: 'Return', onSelect: onFinish };
}

export function KeysStep(props: KeysStepProps) {
  const { chrome, drill } = props;
  const done = drill.step >= 4;
  const footer = backFooter(chrome);
  return (
    <OnboardingStep
      layout="step"
      title={KEYS_COPY.title}
      titleId="onb-title"
      lede={KEYS_COPY.lede}
      footer={{ ...footer, buttons: [...footer.buttons, finishButton(done, props.onFinish)] }}
      {...(chrome.status ? { phaseStatus: chrome.status } : {})}
    >
      <Drill
        state={drill}
        now={props.now}
        head={false}
        {...(props.registry ? { registry: props.registry } : {})}
        onKey={props.onKey}
        onPick={props.onPick}
      />
      <WindowNoticeLine notice={chrome.notice} />
    </OnboardingStep>
  );
}

/** Handlers for the catalog's drill commands; Return (`drill.leave`) finishes setup. */
export function keysCommands(
  onKey: (key: DrillKey) => void,
  onFinish: () => void,
): Record<CommandId, CommandHandlers> {
  return {
    'drill.next': { run: () => onKey('next') },
    'drill.previous': { run: () => onKey('previous') },
    'drill.suggested': { run: () => onKey('suggested') },
    'drill.done': { run: () => onKey('done') },
    'drill.ask': { run: () => onKey('ask') },
    'drill.undo': { run: () => onKey('undo') },
    'drill.leave': { run: onFinish },
  };
}

export interface KeysContainerProps {
  readonly chrome: StepChrome;
  readonly bindKeys: (keys: StepKeys) => void;
  readonly registry: Registry;
  readonly onDone: () => void;
  readonly now?: () => number;
}

export function KeysContainer({ chrome, bindKeys, registry, onDone, now }: KeysContainerProps) {
  const [drill, setDrill] = useState<DrillState>(DRILL_START);
  const [startedAt] = useState(() => (now ?? Date.now)());
  const latest = useRef(onDone);
  latest.current = onDone;
  const onKey = (key: DrillKey) => setDrill(d => drillReduce(d, key));

  useEffect(() => {
    const handlers = keysCommands(
      key => setDrill(d => drillReduce(d, key)),
      () => latest.current(),
    );
    const detach = Object.entries(handlers).map(([id, h]) => registry.attach(id, h));
    return () => detach.forEach(off => off());
  }, [registry]);

  useLayoutEffect(() =>
    bindKeys({ focusKey: 'keys', focus: { kind: 'field', id: DRILL_LIST_ID }, main: onDone }),
  );

  return (
    <KeysStep
      chrome={chrome}
      drill={drill}
      now={startedAt}
      registry={registry}
      onKey={onKey}
      onPick={index => setDrill(d => drillPick(d, index))}
      onFinish={onDone}
    />
  );
}
