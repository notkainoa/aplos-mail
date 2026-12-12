/**
 * Quiet notices over Home/Inbox:
 * 1. When background AI sorting is paused or unconfigured (and the owner did not intentionally turn it off or dismiss).
 * 2. When background AI sorting is actively backfilling existing mail (with a one-click toggle to show or hide unsorted mail).
 */
import { useCallback, useEffect, useState } from 'react';
import type { AiSortingStatus } from '../../data/ai-sorting';
import type { SettingRoute } from '../../commands';
import { openRoute } from '../../shell';
import { Button } from '../../ui/buttons-keys';
import { Text } from '../../ui/surfaces';

const DISMISS_STORAGE_KEY = 'aplos.homeAiNotice.dismissed';

export interface HomeAiNoticeCopy {
  readonly key: string;
  readonly text: string;
  readonly actionLabel: string;
  readonly route: SettingRoute;
}

/** Plain, literal copy for the paused AI sorting state, or null when sorting is active, loading, or turned off. */
export function homeAiNoticeCopy(status: AiSortingStatus): HomeAiNoticeCopy | null {
  switch (status.state) {
    case 'needsConsent':
      return {
        key: 'needsConsent',
        text: 'AI sorting is off until you allow background AI. Showing a plain inbox.',
        actionLabel: 'Turn on in Settings',
        route: 'settings/ai#background',
      };
    case 'needsReconsent':
      return {
        key: 'needsReconsent',
        text: 'AI sorting is paused until you review your updated AI provider. Showing a plain inbox.',
        actionLabel: 'Review in Settings',
        route: 'settings/ai#background',
      };
    case 'needsKey':
      return {
        key: `needsKey:${status.provider}`,
        text: `AI sorting needs a ${status.label} API key. Showing a plain inbox.`,
        actionLabel: 'Add a key',
        route: 'settings/ai',
      };
    case 'providerTrains':
      return {
        key: `providerTrains:${status.provider}`,
        text: `AI sorting is paused for ${status.label} on this plan. Showing a plain inbox.`,
        actionLabel: 'Open Settings',
        route: 'settings/ai',
      };
    default:
      return null;
  }
}

/** Plain copy for the active AI backfill bar over Home. */
export function sortingBackfillCopy(
  count: number,
  hidingUnsorted: boolean,
  waiting = false,
): string {
  const noun = count === 1 ? 'email' : 'emails';
  if (waiting) return `Sorting paused — ${count} ${noun} waiting to retry.`;
  if (hidingUnsorted) return `Sorting ${count} ${noun}… Unsorted mail is hidden until it finishes.`;
  return `Sorting ${count} ${noun}…`;
}

function readDismissed(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(DISMISS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeDismissed(value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(DISMISS_STORAGE_KEY);
    else localStorage.setItem(DISMISS_STORAGE_KEY, value);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export interface HomeAiNoticeProps {
  readonly status: AiSortingStatus;
  /** Number of plain-facts records still awaiting AI sorting while AI is active. */
  readonly unsortedCount?: number;
  /** Whether unsorted records are currently hidden from the Home list. */
  readonly hidingUnsorted?: boolean;
  /** True when sorting has made no progress for a while (e.g. provider rate limit or retry backoff). */
  readonly sortingWaiting?: boolean;
  /** Toggle showing/hiding unsorted records while sorting runs. */
  readonly onToggleUnsorted?: () => void;
}

export function HomeAiNotice({
  status,
  unsortedCount = 0,
  hidingUnsorted = false,
  sortingWaiting = false,
  onToggleUnsorted,
}: HomeAiNoticeProps) {
  const copy = homeAiNoticeCopy(status);
  const [dismissedKey, setDismissedKey] = useState<string | null>(() => readDismissed());

  useEffect(() => {
    if (status.state === 'active' && dismissedKey !== null) {
      setDismissedKey(null);
      writeDismissed(null);
    }
  }, [status.state, dismissedKey]);

  const dismiss = useCallback(() => {
    if (!copy) return;
    setDismissedKey(copy.key);
    writeDismissed(copy.key);
  }, [copy]);

  const openAiSettings = useCallback(() => {
    openRoute(copy?.route ?? 'settings/ai');
  }, [copy]);

  if (status.state === 'active' && unsortedCount > 0) {
    return (
      <div className="aplos-home-ai-notice" role="status">
        <Text variant="small" tone="ink-2">
          {sortingBackfillCopy(unsortedCount, hidingUnsorted, sortingWaiting)}
        </Text>
        {onToggleUnsorted ? (
          <div className="aplos-home-ai-notice__actions">
            <Button
              variant="text"
              size="sm"
              label={hidingUnsorted ? 'Show unsorted' : 'Hide unsorted'}
              onPress={onToggleUnsorted}
            />
          </div>
        ) : null}
      </div>
    );
  }

  if (!copy || dismissedKey === copy.key) return null;
  return (
    <div className="aplos-home-ai-notice" role="status">
      <Text variant="small" tone="ink-2">
        {copy.text}
      </Text>
      <div className="aplos-home-ai-notice__actions">
        <Button variant="text" size="sm" label={copy.actionLabel} onPress={openAiSettings} />
        <Button variant="text" size="sm" label="Dismiss" onPress={dismiss} />
      </div>
    </div>
  );
}
