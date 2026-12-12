/**
 * Quiet, dismissible banner over Inbox when background AI sorting is paused or unconfigured
 * (and the owner did not intentionally turn background AI off or dismiss the notice).
 */
import { useCallback, useEffect, useState } from 'react';
import type { AiSortingStatus } from '../../data/ai-sorting';
import { openRoute } from '../../shell';
import { Button } from '../../ui/buttons-keys';
import { Text } from '../../ui/surfaces';

const DISMISS_STORAGE_KEY = 'aplos.homeAiNotice.dismissed';

export interface HomeAiNoticeCopy {
  readonly key: string;
  readonly text: string;
  readonly actionLabel: string;
}

/** Plain, literal copy for the paused AI sorting state, or null when sorting is active, loading, or turned off. */
export function homeAiNoticeCopy(status: AiSortingStatus): HomeAiNoticeCopy | null {
  switch (status.state) {
    case 'needsConsent':
      return {
        key: 'needsConsent',
        text: 'AI sorting is paused until you allow background AI. Showing a plain inbox.',
        actionLabel: 'Open Settings',
      };
    case 'needsReconsent':
      return {
        key: 'needsReconsent',
        text: 'AI sorting is paused until you review your updated AI provider. Showing a plain inbox.',
        actionLabel: 'Review in Settings',
      };
    case 'needsKey':
      return {
        key: `needsKey:${status.provider}`,
        text: `AI sorting needs a ${status.label} API key. Showing a plain inbox.`,
        actionLabel: 'Add a key',
      };
    case 'providerTrains':
      return {
        key: `providerTrains:${status.provider}`,
        text: `AI sorting is paused for ${status.label} on this plan. Showing a plain inbox.`,
        actionLabel: 'Open Settings',
      };
    default:
      return null;
  }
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
}

export function HomeAiNotice({ status }: HomeAiNoticeProps) {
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
    openRoute('settings/ai');
  }, []);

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
