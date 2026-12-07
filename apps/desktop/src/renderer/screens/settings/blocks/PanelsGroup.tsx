/**
 * Settings → Blocks' Panels group (RETHINK.md Part 3 items 14 and 27): each code panel of yours you added, what you
 * granted it, and Revoke. A revoked panel stops loading, and the access sheet asks again before it loads next time;
 * the change is one line with Undo, like any block change. The shell hands the panels in as `host.panels`.
 */
import { useState, useSyncExternalStore } from 'react';
import { Button } from '../../../ui/buttons-keys';
import { ErrorLine } from '../../../ui/list';
import { SettingRow } from '../../../ui/settings';
import { Group } from '../parts';
import type { BlocksHost } from './controller';

export interface PanelGrantRow {
  readonly name: string;
  readonly title: string;
  /** What you granted, in plain words ("The soccer section, record only."). */
  readonly access: string;
}

export interface PanelsHost {
  /** Your granted panels; the same array until they change. */
  list(): readonly PanelGrantRow[];
  subscribe(listener: () => void): () => void;
  /** Resolves with the Undo that puts the same grant back. */
  revoke(name: string): Promise<(() => Promise<void>) | undefined>;
}

export const REVOKE_FAILED = 'Aplos could not revoke it. Nothing changed. Try again.';

export function PanelsGroupView({
  rows,
  failed,
  onRevoke,
}: {
  rows: readonly PanelGrantRow[];
  failed: string | null;
  onRevoke: (name: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <Group id="set-blocks-panels" label="Panels">
      {rows.map(row => (
        <SettingRow
          key={row.name}
          id={`set-panel-${row.name}`}
          label={row.title}
          description={row.access}
          control={
            <Button
              variant="text"
              label="Revoke"
              ariaLabel={`Revoke ${row.title}`}
              onPress={() => onRevoke(row.name)}
            />
          }
          below={
            failed === row.name ? (
              <ErrorLine
                kind="reason"
                text={REVOKE_FAILED}
                retryable
                placement="settings"
                onAction={() => onRevoke(row.name)}
              />
            ) : undefined
          }
        />
      ))}
    </Group>
  );
}

export function PanelsGroup({ panels, host }: { panels: PanelsHost; host: BlocksHost }) {
  const rows = useSyncExternalStore(panels.subscribe, panels.list, panels.list);
  const [failed, setFailed] = useState<string | null>(null);
  const revoke = (name: string) => {
    const title = rows.find(row => row.name === name)?.title ?? name;
    setFailed(null);
    panels.revoke(name).then(
      undo => host.undoLine(`Revoked ${title}. It no longer loads.`, () => void undo?.()),
      () => setFailed(name),
    );
  };
  return <PanelsGroupView rows={rows} failed={failed} onRevoke={revoke} />;
}
