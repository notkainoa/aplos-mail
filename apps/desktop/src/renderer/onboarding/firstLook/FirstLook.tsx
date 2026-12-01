/**
 * Step 4, a first look at Home (RETHINK Part 2 and Part 5). The newest mail in Home's sections as real ListRows, each
 * with the plain sentence that says why it is there; no AI ornament, and it reads the same with or without an AI key.
 * Nothing on this step changes mail: the rows are a look, the keys come next. Return goes on, Esc goes back.
 */
import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { toIsoDateTime } from '../../data';
import { OnboardingStep } from '../../ui/onboarding';
import { EmptyLine, ErrorLine, ListBox, ListGroup, ListRow } from '../../ui/list';
import { backFooter, MAIN_LABEL, type StepChrome, type StepKeys } from '../flow';
import { WindowNoticeLine } from '../WindowNotice';
import {
  FIRST_LOOK_COPY,
  loadFirstLook,
  NO_HOST_PORTS,
  type FirstLookGroup,
  type FirstLookPorts,
  type FirstLookState,
} from './firstLook.model';

const noop = () => {};

export interface FirstLookStepProps {
  readonly chrome: StepChrome;
  readonly state: FirstLookState;
  readonly onContinue: () => void;
  readonly onRetry: () => void;
}

function Groups({ groups }: { readonly groups: readonly FirstLookGroup[] }) {
  const uid = useId();
  return (
    <div className="onb-wide">
      <ListBox binding={{ id: `${uid}-home`, label: FIRST_LOOK_COPY.listLabel }}>
        {groups.map(group => (
          <ListGroup
            key={group.id}
            header={{
              id: `${uid}-${group.id}`,
              label: group.label,
              variant: 'section',
              count: group.rows.length,
            }}
          >
            {group.rows.map(row => (
              <ListRow
                key={row.id}
                id={`${uid}-${row.id}`}
                layout="home"
                density="compact"
                sender={row.sender}
                primary={row.why}
                unread={row.unread}
                date={toIsoDateTime(row.date)}
                cursor={false}
                picked={false}
                picking={false}
                hoverActions={[]}
                onSelect={noop}
                onOpen={noop}
                onAction={noop}
              />
            ))}
          </ListGroup>
        ))}
      </ListBox>
    </div>
  );
}

function Body({ state, onRetry }: Pick<FirstLookStepProps, 'state' | 'onRetry'>) {
  if (state.phase === 'loading') return <EmptyLine text={FIRST_LOOK_COPY.loading} />;
  if (state.phase === 'failed') {
    return (
      <div className="onb-wide">
        <ErrorLine
          kind="reason"
          text={`${FIRST_LOOK_COPY.failed}. ${FIRST_LOOK_COPY.failedDetail}`}
          retryable
          placement="checklist"
          onAction={onRetry}
        />
      </div>
    );
  }
  if (state.groups.length === 0) {
    return <EmptyLine text={FIRST_LOOK_COPY.empty} detail={FIRST_LOOK_COPY.emptyDetail} />;
  }
  return <Groups groups={state.groups} />;
}

export function FirstLookStep({ chrome, state, onContinue, onRetry }: FirstLookStepProps) {
  return (
    <OnboardingStep
      layout="step"
      title={FIRST_LOOK_COPY.title}
      titleId="onb-title"
      lede={FIRST_LOOK_COPY.lede}
      actions={[
        {
          label: MAIN_LABEL.firstLook,
          emphasis: 'filled',
          keys: 'Return',
          keyHint: 'always',
          onSelect: onContinue,
        },
      ]}
      footer={backFooter(chrome)}
      {...(chrome.status ? { phaseStatus: chrome.status } : {})}
    >
      <Body state={state} onRetry={onRetry} />
      <WindowNoticeLine notice={chrome.notice} />
    </OnboardingStep>
  );
}

export interface FirstLookContainerProps {
  readonly chrome: StepChrome;
  readonly bindKeys: (keys: StepKeys) => void;
  readonly onDone: () => void;
  /** Reads Home's sections; without a panel host the step shows the empty line. */
  readonly ports?: FirstLookPorts;
}

export function FirstLookContainer({ chrome, bindKeys, onDone, ports }: FirstLookContainerProps) {
  const [state, setState] = useState<FirstLookState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const source = ports ?? NO_HOST_PORTS;

  useEffect(() => {
    let live = true;
    setState({ phase: 'loading' });
    void loadFirstLook(source).then(next => {
      if (live) setState(next);
    });
    return () => {
      live = false;
    };
  }, [source, attempt]);

  useLayoutEffect(() =>
    bindKeys({
      focusKey: 'firstLook',
      focus: { kind: 'button', label: MAIN_LABEL.firstLook },
      main: onDone,
    }),
  );

  return (
    <FirstLookStep
      chrome={chrome}
      state={state}
      onContinue={onDone}
      onRetry={() => setAttempt(n => n + 1)}
    />
  );
}
