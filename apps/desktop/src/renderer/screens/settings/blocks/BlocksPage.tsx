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
import { Group } from '../parts';
import type { BlockFailure, BlocksState, HistoryView } from './controller';
import {
  BLOCK_GROUPS,
  blockLabel,
  blocksOf,
  canReset,
  filePath,
  historyLabel,
  originTag,
  refKey,
  savedAtLabel,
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
}

const rowDomId = (ref: BlockRef): string => `set-blocks-${ref.kind}-${ref.name}`;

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
  return (
    <>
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
    </>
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
      ) : null}
      {snapshot
        ? BLOCK_GROUPS.map(group => {
            const entries = blocksOf(snapshot, group.kind);
            if (entries.length === 0) return null;
            return (
              <Group key={group.kind} id={`set-blocks-${group.kind}`} label={group.label}>
                {entries.map(entry => (
                  <BlockRow
                    key={refKey(entry)}
                    entry={entry}
                    failure={failures[refKey(entry)]}
                    actions={actions}
                  />
                ))}
              </Group>
            );
          })
        : null}
      {state.history ? <HistoryDialog view={state.history} actions={actions} /> : null}
    </>
  );
}
