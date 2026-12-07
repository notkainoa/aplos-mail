import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { AlertCircle, Check, FileCode2, ShieldCheck } from 'lucide-react';
import { Button } from '../../ui/buttons-keys';
import {
  confirmKeepBlock,
  createBlockPreviewState,
  interpretPreviewKey,
  markBlockUndone,
  refuseKeepBlock,
  startKeepBlock,
  type BlockPreviewState,
} from './blockPreviewModel';
import {
  describeBlockOrigin,
  describeBlockPreview,
  describePreviewSpeed,
  type BlockPreview,
  type BlockPreviewPort,
} from './ports';

/**
 * Block preview on open (RETHINK.md Part 3 items 20 and 33): when a block file is new or changed, shows the
 * plain-words preview of what it will do (e.g. "Archives mail from shop.example, 12 conversations now.") with
 * Keep and Undo before it applies.
 */

export interface BlockPreviewCardProps {
  readonly preview: BlockPreview;
  readonly port: BlockPreviewPort;
  /** Optional initial state override for stories and tests (e.g. refused Keep showing Retry). */
  readonly initialState?: BlockPreviewState;
  readonly onDone?: (outcome: 'kept' | 'undone') => void;
}

let blockOpSeq = 0;

function nextBlockOpId(): string {
  blockOpSeq += 1;
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${blockOpSeq}`;
  return `blk-${blockOpSeq}-${suffix}`;
}

export function BlockPreviewCard({ preview, port, initialState, onDone }: BlockPreviewCardProps) {
  const [state, setState] = useState<BlockPreviewState>(
    () => initialState ?? createBlockPreviewState(preview),
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const titleId = useId();
  const detailId = useId();

  useEffect(() => {
    if (!initialState) {
      const next = createBlockPreviewState(preview);
      stateRef.current = next;
      setState(next);
    }
  }, [preview, initialState]);

  const handleKeep = useCallback(() => {
    const nextOpId = nextBlockOpId();
    const result = startKeepBlock(stateRef.current, nextOpId);
    if (!result.opId) return;

    stateRef.current = result.state;
    setState(result.state);

    const opId = result.opId;
    const isShared = preview.change === 'shared';
    const request = isShared && port.add ? port.add(preview.id, opId) : port.keep(preview.id, opId);
    void request.then(
      res => {
        if (res.ok) {
          setState(current => {
            const next = confirmKeepBlock(current);
            stateRef.current = next;
            return next;
          });
          onDone?.('kept');
        } else {
          setState(current => {
            const next = refuseKeepBlock(
              current,
              res.reason ??
                (isShared
                  ? "Couldn't add this block. Nothing changed."
                  : "Couldn't apply this block. Nothing changed."),
            );
            stateRef.current = next;
            return next;
          });
        }
      },
      () => {
        setState(current => {
          const next = refuseKeepBlock(
            current,
            isShared
              ? "Couldn't add this block. Nothing changed."
              : "Couldn't apply this block. Nothing changed.",
          );
          stateRef.current = next;
          return next;
        });
      },
    );
  }, [onDone, port, preview.change, preview.id]);

  const handleUndo = useCallback(() => {
    const current = stateRef.current;
    if (current.status === 'undone' || current.status === 'kept' || current.status === 'applying') {
      return;
    }
    const next = markBlockUndone(current);
    stateRef.current = next;
    setState(next);
    const request =
      preview.change === 'shared' && port.cancel ? port.cancel(preview.id) : port.undo(preview.id);
    void request.then(
      () => {
        onDone?.('undone');
      },
      () => {
        onDone?.('undone');
      },
    );
  }, [onDone, port, preview.change, preview.id]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null;
      if (
        (event.key === 'Enter' || event.key === ' ') &&
        target !== null &&
        target.closest('button, a[href]') !== null
      ) {
        return;
      }

      const intent = interpretPreviewKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        isComposing: event.nativeEvent.isComposing,
      });
      if (!intent) return;
      event.preventDefault();
      if (intent === 'keep') {
        handleKeep();
      } else {
        handleUndo();
      }
    },
    [handleKeep, handleUndo],
  );

  const speedNote = describePreviewSpeed(preview.speed);
  const origin = describeBlockOrigin(preview);
  const headline = describeBlockPreview(preview);
  const isShared = preview.change === 'shared';
  const isInvalid = state.status === 'invalid';
  const isRefused = state.status === 'refused';
  const isApplying = state.status === 'applying';
  const isFinished = state.status === 'kept' || state.status === 'undone';
  const primaryLabel = isRefused ? 'Retry' : isShared ? 'Add' : 'Keep';
  const secondaryLabel = isInvalid ? 'Dismiss' : isShared ? 'Cancel' : 'Undo';

  return (
    <section
      className="chk-preview-wrap"
      aria-labelledby={titleId}
      aria-describedby={detailId}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="chk-live" role="status" aria-live="polite" aria-atomic="true">
        {state.announcement}
      </div>

      <article className="chk-preview-card" data-status={state.status}>
        <div className="chk-preview-card__eyebrow">
          {preview.blockKind === 'panel' ? (
            <ShieldCheck className="chk-preview-card__icon" aria-hidden="true" />
          ) : (
            <FileCode2 className="chk-preview-card__icon" aria-hidden="true" />
          )}
          <span>{origin}</span>
        </div>

        <h2 id={titleId} className="chk-preview-card__headline">
          {headline}
        </h2>

        <p id={detailId} className="chk-preview-card__detail">
          {speedNote ??
            (isShared
              ? 'Nothing is added until you press Add.'
              : 'Review what this block will do before it applies.')}
        </p>

        {preview.details.length > 0 ? (
          <ul className="chk-preview-card__details" aria-label="Block details">
            {preview.details.map(line => (
              <li key={line} className="chk-preview-card__detail-line">
                {line}
              </li>
            ))}
          </ul>
        ) : null}

        {preview.permissions && preview.permissions.length > 0 ? (
          <ul className="chk-preview-card__perms" aria-label="Panel permissions">
            {preview.permissions.map(perm => (
              <li key={perm} className="chk-preview-card__perm">
                <Check className="chk-preview-card__perm-icon" aria-hidden="true" />
                <span>{perm}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {preview.samples && preview.samples.length > 0 ? (
          <div className="chk-preview-card__samples">
            <div className="chk-preview-card__samples-label">Matching conversations now</div>
            <ul className="chk-preview-card__sample-list">
              {preview.samples.map(sample => (
                <li key={sample.conversationId} className="chk-preview-card__sample">
                  <span className="chk-preview-card__sample-sender">{sample.sender}</span>
                  <span className="chk-preview-card__sample-subject">{sample.subject}</span>
                  <time className="chk-preview-card__sample-date">{sample.dateLabel}</time>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {state.errorReason ? (
          <div className="chk-preview-card__error" role="alert">
            <AlertCircle className="chk-row__error-icon" aria-hidden="true" />
            <span>{state.errorReason}</span>
          </div>
        ) : null}

        {isFinished ? (
          <p className="chk-preview-card__settled">
            {state.status === 'kept'
              ? isShared
                ? 'Added. You can remove or undo this block in Settings at any time.'
                : 'Applied. You can undo this change at any time.'
              : isShared
                ? 'Canceled. Nothing was added.'
                : 'Undone. Nothing changed.'}
          </p>
        ) : (
          <div className="chk-preview-card__actions">
            {!isInvalid ? (
              <Button
                variant="filled"
                size="md"
                label={primaryLabel}
                keys="Return"
                keyHint="always"
                busy={isApplying}
                disabled={isApplying}
                onPress={handleKeep}
              />
            ) : null}
            <Button
              variant="text"
              size="md"
              label={secondaryLabel}
              commandId={isShared || isInvalid ? undefined : 'app.undo'}
              keyHint={isShared || isInvalid ? undefined : 'hint'}
              disabled={isApplying}
              onPress={handleUndo}
            />
          </div>
        )}
      </article>
    </section>
  );
}
