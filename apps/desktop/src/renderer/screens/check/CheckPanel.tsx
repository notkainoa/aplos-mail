import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { AlertCircle, CircleHelp, EyeOff, FileText } from 'lucide-react';
import type { Density } from '@aplos/contract/panels/kit';
import { Button } from '../../ui/buttons-keys';
import { EmptyLine, SectionHeader } from '../../ui/list';
import {
  applyOptimisticCorrection,
  confirmCheckOp,
  correctionForIntent,
  createCheckState,
  focusedItem,
  interpretCheckKey,
  moveFocus,
  refuseCheckOp,
  retryRefusedRow,
  setFocusIndex,
  type CheckState,
} from './checkModel';
import {
  checkKindLabel,
  correctionLabel,
  suggestedCorrectionFor,
  type CheckCorrection,
  type CheckItem,
  type CheckPort,
} from './ports';

/**
 * Check my work (RETHINK.md Part 1 item 9, Part 3 item 12): a quiet list of what the sorter hid or shortened
 * recently, each with its reason and a one-key correction. Keys land in the panel first, state updates synchronously
 * on keydown, and a refused write puts the row back in place with Retry (DESIGN.md §5 rules 1, 2 and 11).
 */

export interface CheckPanelProps {
  readonly items: readonly CheckItem[];
  readonly port: CheckPort;
  readonly density?: Density;
  /** Optional initial state override for stories and tests (e.g. a refused row showing Retry). */
  readonly initialState?: CheckState;
  /** Called for any unbound key so the panel protocol can forward it to the core. */
  readonly onForwardKey?: (chord: string) => void;
}

function formatShortDate(epochMs: number): string {
  const date = new Date(epochMs);
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function KindIcon({ kind }: { readonly kind: CheckItem['kind'] }) {
  if (kind === 'hidden') return <EyeOff className="chk-row__icon" aria-hidden="true" />;
  if (kind === 'shortened') return <FileText className="chk-row__icon" aria-hidden="true" />;
  return <CircleHelp className="chk-row__icon" aria-hidden="true" />;
}

function senderOf(item: CheckItem): string {
  return item.record.headers.from.name ?? item.record.headers.from.address ?? 'No sender';
}

export function CheckPanel({
  items,
  port,
  density = 'comfortable',
  initialState,
  onForwardKey,
}: CheckPanelProps) {
  const [state, setState] = useState<CheckState>(() => initialState ?? createCheckState(items));
  const opSeq = useRef(0);
  const headingId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!initialState) {
      setState(createCheckState(items));
    }
  }, [items, initialState]);

  const submitCorrection = useCallback(
    (index: number, correction: CheckCorrection) => {
      const opId = `chk-${++opSeq.current}`;
      let dispatched: { opId: string; conversationId: string } | undefined;

      setState(current => {
        const result = applyOptimisticCorrection(current, index, correction, opId);
        if (result.op) {
          dispatched = {
            opId: result.op.opId,
            conversationId: result.op.item.record.conversationId,
          };
        }
        return result.state;
      });

      if (!dispatched) return;
      const { opId: id, conversationId } = dispatched;
      void port.applyCorrection(id, conversationId, correction).then(
        res => {
          setState(current =>
            res.ok
              ? confirmCheckOp(current, id)
              : refuseCheckOp(current, id, res.reason ?? "Couldn't save that. Nothing changed."),
          );
        },
        () => {
          setState(current => refuseCheckOp(current, id, "Couldn't save that. Nothing changed."));
        },
      );
    },
    [port],
  );

  const handleRetry = useCallback(
    (conversationId: string) => {
      let retried: { opId: string; correction: CheckCorrection } | undefined;

      setState(current => {
        const result = retryRefusedRow(current, conversationId);
        if (result.op) {
          retried = { opId: result.op.opId, correction: result.op.correction };
        }
        return result.state;
      });

      if (!retried) return;
      const { opId, correction } = retried;
      void port.applyCorrection(opId, conversationId, correction).then(
        res => {
          setState(current =>
            res.ok
              ? confirmCheckOp(current, opId)
              : refuseCheckOp(current, opId, res.reason ?? "Couldn't save that. Nothing changed."),
          );
        },
        () => {
          setState(current => refuseCheckOp(current, opId, "Couldn't save that. Nothing changed."));
        },
      );
    },
    [port],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const inTextInput =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      const intent = interpretCheckKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        isComposing: event.nativeEvent.isComposing,
        inTextInput,
      });
      if (!intent) return;

      if (intent.kind === 'forward') {
        onForwardKey?.(intent.chord);
        return;
      }

      event.preventDefault();

      if (intent.kind === 'next') {
        setState(current => moveFocus(current, 1));
        return;
      }
      if (intent.kind === 'prev') {
        setState(current => moveFocus(current, -1));
        return;
      }

      const active = focusedItem(state);
      if (!active) return;

      if (intent.kind === 'open') {
        port.openConversation(active.record.conversationId);
        return;
      }

      const correction = correctionForIntent(intent, active);
      if (correction) {
        submitCorrection(state.focusIndex, correction);
      }
    },
    [onForwardKey, port, state, submitCorrection],
  );

  const active = focusedItem(state);
  const activeOptionId = active ? `chk-row-${active.record.conversationId}` : undefined;

  return (
    <div
      ref={listRef}
      className="chk-column"
      data-density={density}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Check my work"
    >
      <div className="chk-live" role="status" aria-live="polite" aria-atomic="true">
        {state.announcement}
      </div>

      {state.items.length === 0 ? (
        <EmptyLine
          placement="pane"
          text="Nothing to check right now"
          detail="Mail the sorter hides or shortens appears here with its reason."
        />
      ) : (
        <section className="chk-section" aria-labelledby={headingId}>
          <SectionHeader
            id={headingId}
            label="Check my work"
            variant="section"
            count={state.items.length}
          />
          <p className="chk-intro">
            What the sorter hid or shortened recently. Press Space to correct the selected item, or
            E if it looks right.
          </p>

          <div
            className="chk-list"
            role="listbox"
            aria-labelledby={headingId}
            aria-activedescendant={activeOptionId}
          >
            {state.items.map((item, index) => {
              const id = item.record.conversationId;
              const isFocused = index === state.focusIndex;
              const error = state.errors.get(id);
              const suggested = suggestedCorrectionFor(item);
              const sender = senderOf(item);
              const unread = item.record.headers.unread;

              return (
                <div
                  key={id}
                  id={`chk-row-${id}`}
                  role="option"
                  aria-selected={isFocused}
                  className="chk-row"
                  data-focused={isFocused ? 'true' : undefined}
                  data-unread={unread ? 'true' : undefined}
                  data-error={error ? 'true' : undefined}
                  onClick={() => setState(current => setFocusIndex(current, index))}
                  onDoubleClick={() => port.openConversation(id)}
                >
                  <div className="chk-row__main">
                    <div className="chk-row__top">
                      <span className="chk-row__sender">{sender}</span>
                      <span className="chk-row__subject">{item.record.headers.subject}</span>
                      <time className="chk-row__date">
                        {formatShortDate(item.record.headers.date)}
                      </time>
                    </div>

                    <div className="chk-row__meta">
                      <span className="chk-row__kind">
                        <KindIcon kind={item.kind} />
                        <span>{checkKindLabel(item)}</span>
                      </span>
                      <span className="chk-row__why">{item.record.why}</span>
                    </div>

                    {item.record.short ? (
                      <p className="chk-row__short">{item.record.short}</p>
                    ) : null}

                    {error ? (
                      <div className="chk-row__error" role="alert">
                        <AlertCircle className="chk-row__error-icon" aria-hidden="true" />
                        <span className="chk-row__error-text">{error.reason}</span>
                        <Button
                          variant="text"
                          size="sm"
                          label="Retry"
                          onPress={() => handleRetry(id)}
                        />
                      </div>
                    ) : null}
                  </div>

                  {isFocused ? (
                    <div className="chk-row__actions">
                      <Button
                        variant="filled"
                        size="sm"
                        label={correctionLabel(suggested)}
                        commandId="mail.suggested"
                        keyHint="always"
                        onPress={() => submitCorrection(index, suggested)}
                      />
                      <Button
                        variant="text"
                        size="sm"
                        label="Looks right"
                        commandId="mail.done"
                        keyHint="hint"
                        onPress={() => submitCorrection(index, { kind: 'looksRight' })}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
