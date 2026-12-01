/**
 * Settings → Blocks: every section, treatment, rule, theme and keys file in use, ours and yours (RETHINK.md Part 3
 * items 15 to 22 and 28). An edited default says so and offers Reset; a skipped file says why in plain words, and
 * Home keeps working without it; any file with earlier versions opens its history, where each version can be put
 * back. Composed from `renderer/ui` only; the state comes from `controller.ts`.
 */
import { Button } from '../../../ui/buttons-keys';
import { ErrorLine } from '../../../ui/list';
import { SettingRow } from '../../../ui/settings';
import { Dialog, Text } from '../../../ui/surfaces';
import { Anchor, Group } from '../parts';
import type { BlockFailure, BlocksState, CompareView, HistoryView } from './controller';
import {
  BLOCK_GROUPS,
  blockLabel,
  blocksOf,
  canReset,
  compareLabel,
  DIFF_MARKS,
  diffLines,
  filePath,
  historyLabel,
  originTag,
  refKey,
  savedAtLabel,
  SKIPPED_ANCHOR,
  SKIPPED_LINE,
  UPDATED_LINE,
} from './model';
import type { BlockEntry, BlockRef, BlockVersion, BrokenBlock } from './source';

export interface BlocksPageActions {
  readonly reload: () => void;
  readonly reset: (ref: BlockRef) => void;
  readonly openHistory: (ref: BlockRef) => void;
  readonly closeHistory: () => void;
  readonly restore: (ref: BlockRef, version: BlockVersion) => void;
  readonly openCompare: (ref: BlockRef) => void;
  readonly closeCompare: () => void;
  readonly keepMine: (ref: BlockRef) => void;
  readonly useNew: (ref: BlockRef) => void;
}

/** A file can be in use (our original, as a fallback) and skipped (your broken copy) at once, so each has its own id. */
const rowDomId = (ref: BlockRef): string =>
  `set-blocks-${'reason' in ref ? 'skipped-' : ''}${ref.kind}-${ref.name}`;

const controlsDomId = (ref: BlockRef): string => `${rowDomId(ref)}-controls`;

/** A Compare choice removes the Compare button the dialog would hand focus back to, so focus goes to the row's
    next control once the row has redrawn. */
const focusRowAfter = (ref: BlockRef): void => {
  requestAnimationFrame(() => {
    document
      .getElementById(controlsDomId(ref))
      ?.querySelector<HTMLElement>('button')
      ?.focus({ preventScroll: true });
  });
};

function Controls({
  block,
  label,
  actions,
}: {
  block: BlockEntry | BrokenBlock;
  label: string;
  actions: BlocksPageActions;
}) {
  const labelledBy = rowDomId(block);
  const updated = 'origin' in block && block.origin === 'edited' && block.originalUpdated;
  return (
    <span id={controlsDomId(block)} className="settings-blocks-controls">
      {updated ? (
        <Button
          variant="text"
          size="sm"
          label="Compare"
          ariaLabel={compareLabel(label)}
          onPress={() => actions.openCompare(block)}
        />
      ) : null}
      {block.versions > 0 ? (
        <Button
          variant="text"
          size="sm"
          label="History"
          ariaLabel={historyLabel(block.kind, label)}
          onPress={() => actions.openHistory(block)}
        />
      ) : null}
      {canReset(block) ? (
        <Button
          variant="text"
          size="sm"
          label="Reset"
          labelledBy={labelledBy}
          onPress={() => actions.reset(block)}
        />
      ) : null}
    </span>
  );
}

function Failure({ failure }: { failure: BlockFailure | undefined }) {
  if (!failure) return null;
  return (
    <ErrorLine
      kind="reason"
      text={failure.reason}
      retryable
      placement="settings"
      onAction={failure.retry}
    />
  );
}

function BlockRow({
  entry,
  failure,
  actions,
}: {
  entry: BlockEntry;
  failure: BlockFailure | undefined;
  actions: BlocksPageActions;
}) {
  const label = blockLabel(entry);
  const updated = entry.origin === 'edited' && entry.originalUpdated;
  return (
    <SettingRow
      id={rowDomId(entry)}
      label={label}
      tag={originTag(entry)}
      description={entry.summary}
      control={<Controls block={entry} label={label} actions={actions} />}
      below={
        failure ? (
          <Failure failure={failure} />
        ) : updated ? (
          <Text variant="small" tone="dim">
            {UPDATED_LINE}
          </Text>
        ) : undefined
      }
    />
  );
}

function BrokenRow({
  broken,
  failure,
  actions,
}: {
  broken: BrokenBlock;
  failure: BlockFailure | undefined;
  actions: BlocksPageActions;
}) {
  const file = filePath(broken);
  return (
    <SettingRow
      id={rowDomId(broken)}
      label={file}
      meta={broken.fallback === 'ours' ? 'Using the default' : undefined}
      description={broken.reason}
      descriptionTone="attention"
      control={<Controls block={broken} label={file} actions={actions} />}
      below={<Failure failure={failure} />}
    />
  );
}

function VersionRow({
  view,
  version,
  newest,
  actions,
}: {
  view: HistoryView;
  version: BlockVersion;
  newest: boolean;
  actions: BlocksPageActions;
}) {
  const id = `set-blocks-version-${version.id}`;
  return (
    <SettingRow
      id={id}
      label={savedAtLabel(version.savedAt)}
      description={version.summary ?? 'This version was skipped as broken.'}
      control={
        <Button
          variant="text"
          size="sm"
          label={newest ? 'Undo last change' : 'Restore'}
          labelledBy={id}
          onPress={() => actions.restore(view.ref, version)}
        />
      }
    />
  );
}

function HistoryDialog({ view, actions }: { view: HistoryView; actions: BlocksPageActions }) {
  const versions = view.versions;
  return (
    <Dialog
      open
      size="md"
      title={historyLabel(view.ref.kind, view.label)}
      description={`Earlier versions of ${filePath(view.ref)}, newest first.`}
      onClose={actions.closeHistory}
      footer={
        <Button
          variant="text"
          label="Close"
          keys="Esc"
          keyHint="always"
          onPress={actions.closeHistory}
        />
      }
    >
      {view.error ? (
        <ErrorLine
          kind="reason"
          text={view.error}
          retryable
          placement="settings"
          onAction={() => actions.openHistory(view.ref)}
        />
      ) : null}
      {versions && versions.length === 0 && !view.error ? (
        <p className="settings-note">No earlier versions yet.</p>
      ) : null}
      {versions?.map((version, i) => (
        <VersionRow
          key={version.id}
          view={view}
          version={version}
          newest={i === 0}
          actions={actions}
        />
      ))}
    </Dialog>
  );
}

function Diff({ mine, ours }: { mine: string; ours: string }) {
  return (
    <pre className="settings-diff">
      {diffLines(mine, ours).map((line, i) => (
        <span key={i} className="settings-diff__line" data-side={line.side}>
          <span className="settings-diff__mark">{DIFF_MARKS[line.side]}</span>
          {line.text}
        </span>
      ))}
    </pre>
  );
}

function CompareDialog({ view, actions }: { view: CompareView; actions: BlocksPageActions }) {
  const files = view.files;
  return (
    <Dialog
      open
      size="lg"
      title={compareLabel(view.label)}
      description={`Your copy of ${filePath(view.ref)} beside the original Aplos updated. − is only in yours, + only in the new one.`}
      onClose={actions.closeCompare}
      footer={
        files ? (
          <>
            <Button
              variant="text"
              label="Keep mine"
              onPress={() => {
                actions.keepMine(view.ref);
                focusRowAfter(view.ref);
              }}
            />
            <Button
              variant="filled"
              label="Use the new one"
              onPress={() => {
                actions.useNew(view.ref);
                focusRowAfter(view.ref);
              }}
            />
          </>
        ) : (
          <Button
            variant="text"
            label="Close"
            keys="Esc"
            keyHint="always"
            onPress={actions.closeCompare}
          />
        )
      }
    >
      {view.error ? (
        <ErrorLine
          kind="reason"
          text={view.error}
          retryable
          placement="settings"
          onAction={() => actions.openCompare(view.ref)}
        />
      ) : null}
      {files ? <Diff mine={files.mine} ours={files.ours} /> : null}
    </Dialog>
  );
}

export function BlocksPage({ state, actions }: { state: BlocksState; actions: BlocksPageActions }) {
  const { snapshot, readError, failures } = state;
  return (
    <>
      {readError ? (
        <div className="settings-failure-row">
          <ErrorLine
            kind="reason"
            text={readError}
            retryable
            placement="settings"
            onAction={actions.reload}
          />
        </div>
      ) : null}
      {snapshot && snapshot.broken.length > 0 ? (
        <Anchor section="blocks" anchor={SKIPPED_ANCHOR}>
          <Group id="set-blocks-skipped" label="Skipped files">
            <p className="settings-note">{SKIPPED_LINE}</p>
            {snapshot.broken.map(broken => (
              <BrokenRow
                key={refKey(broken)}
                broken={broken}
                failure={failures[refKey(broken)]}
                actions={actions}
              />
            ))}
          </Group>
        </Anchor>
      ) : null}
      {snapshot
        ? BLOCK_GROUPS.map(group => {
            const entries = blocksOf(snapshot, group.kind);
            if (entries.length === 0) return null;
            return (
              <Anchor key={group.kind} section="blocks" anchor={group.anchor}>
                <Group id={`set-blocks-${group.kind}`} label={group.label}>
                  {entries.map(entry => (
                    <BlockRow
                      key={refKey(entry)}
                      entry={entry}
                      failure={failures[refKey(entry)]}
                      actions={actions}
                    />
                  ))}
                </Group>
              </Anchor>
            );
          })
        : null}
      {state.history ? <HistoryDialog view={state.history} actions={actions} /> : null}
      {state.compare ? <CompareDialog view={state.compare} actions={actions} /> : null}
    </>
  );
}
