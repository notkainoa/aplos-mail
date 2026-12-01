/**
 * The kinds review, a mode of the first-sync screen (RETHINK Part 2): one kind at a time with its newest example as a
 * real ListRow and our pick in plain words, then the promos question. Presentational: Return (the filled button) keeps
 * the pick or keeps promos hidden, Change steps to the next treatment, More kinds goes on, and Esc opens Aplos with our
 * picks. Keys reach it through the first-sync screen's registry handlers.
 */
import { useId } from 'react';
import { toIsoDateTime } from '../../data';
import { ErrorLine, ListBox, ListGroup, ListRow } from '../../ui/list';
import { OnboardingStep } from '../../ui/onboarding';
import type { StepButton } from '../../ui/props';
import { Text } from '../../ui/surfaces';
import type { WindowNotice } from '../flow';
import { WindowNoticeLine } from '../WindowNotice';
import {
  choiceLine,
  currentKind,
  hasMore,
  KINDS_COPY,
  pickOf,
  positionLine,
  type ReviewKind,
  type ReviewState,
} from './kinds.model';

const noop = () => {};

export interface KindsReviewProps {
  readonly state: ReviewState;
  /** The last choice could not be saved: one plain line with Try again. */
  readonly failed: boolean;
  readonly notice?: WindowNotice;
  readonly onKeep: () => void;
  readonly onChange: () => void;
  readonly onMore: () => void;
  readonly onPromos: (show: boolean) => void;
  readonly onRetry: () => void;
}

function Example({ kind }: { readonly kind: ReviewKind }) {
  const uid = useId();
  return (
    <div className="onb-wide">
      <ListBox binding={{ id: `${uid}-kind`, label: kind.label }}>
        <ListGroup
          header={{ id: `${uid}-group`, label: kind.label, variant: 'section', count: kind.count }}
        >
          <ListRow
            id={`${uid}-example`}
            layout="home"
            density="compact"
            sender={kind.example.sender}
            primary={kind.example.why}
            unread={kind.example.unread}
            date={toIsoDateTime(kind.example.date)}
            cursor={false}
            picked={false}
            picking={false}
            hoverActions={[]}
            onSelect={noop}
            onOpen={noop}
            onAction={noop}
          />
        </ListGroup>
      </ListBox>
    </div>
  );
}

function kindButtons(props: KindsReviewProps): StepButton[] {
  return [
    {
      label: KINDS_COPY.change,
      emphasis: 'text',
      commandId: 'onboarding.change',
      keyHint: 'hint',
      onSelect: props.onChange,
    },
    {
      label: KINDS_COPY.keep,
      emphasis: 'filled',
      keys: 'Return',
      keyHint: 'always',
      onSelect: props.onKeep,
    },
  ];
}

function promosButtons(props: KindsReviewProps): StepButton[] {
  const buttons: StepButton[] = [];
  if (hasMore(props.state))
    buttons.push({ label: KINDS_COPY.more, emphasis: 'text', onSelect: props.onMore });
  buttons.push({
    label: KINDS_COPY.promosShow,
    emphasis: 'text',
    onSelect: () => props.onPromos(true),
  });
  buttons.push({
    label: KINDS_COPY.promosHide,
    emphasis: 'filled',
    keys: 'Return',
    keyHint: 'always',
    onSelect: () => props.onPromos(false),
  });
  return buttons;
}

function Failed({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <ErrorLine
      kind="reason"
      text={`${KINDS_COPY.failed}. ${KINDS_COPY.failedDetail}`}
      retryable
      placement="checklist"
      onAction={onRetry}
    />
  );
}

export function KindsReview(props: KindsReviewProps) {
  const titleId = `${useId()}-title`;
  const kind = currentKind(props.state);
  const status = kind ? positionLine(props.state) : KINDS_COPY.promosQuestion;
  return (
    <div className="fs" data-keyctx="firstSync" data-mode="kinds">
      <OnboardingStep
        layout="step"
        title={KINDS_COPY.title}
        titleId={titleId}
        lede={kind ? KINDS_COPY.lede : KINDS_COPY.promosLede}
        footer={{
          note: 'escOpensAplos',
          buttons: kind ? kindButtons(props) : promosButtons(props),
        }}
        phaseStatus={props.notice?.text ?? status}
      >
        {kind ? (
          <div className="fs-rows">
            <Example kind={kind} />
            <Text variant="heading">{choiceLine(kind, pickOf(props.state, kind))}</Text>
            <Text variant="small">{positionLine(props.state)}</Text>
          </div>
        ) : (
          <Text variant="heading">{KINDS_COPY.promosQuestion}</Text>
        )}
        {props.failed ? <Failed onRetry={props.onRetry} /> : null}
        <WindowNoticeLine notice={props.notice} />
      </OnboardingStep>
    </div>
  );
}
