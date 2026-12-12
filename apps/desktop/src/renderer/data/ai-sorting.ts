/**
 * Live background AI sorting readiness for the renderer: drives the "Home" vs "Inbox" naming
 * and the dismissible no-AI notice on Home when sorting is paused unexpectedly.
 * Mirrors `packages/engine/src/ai/impl/gate.ts` (`backgroundGate` + `keyed`).
 */
import { useEffect, useState } from 'react';
import { api, useConsent, useSettings } from './index';
import type { AiProvider, Consent, Settings } from './contract-shapes';

const DEFAULT_SORTING_PROVIDER = 'groq';

export type AiSortingStatus =
  | { readonly state: 'loading' }
  | { readonly state: 'active' }
  | { readonly state: 'off' }
  | { readonly state: 'needsConsent' }
  | { readonly state: 'needsReconsent' }
  | { readonly state: 'needsKey'; readonly provider: string; readonly label: string }
  | { readonly state: 'providerTrains'; readonly provider: string; readonly label: string };

/** Pure status of background AI sorting from the live settings, consent and provider rows. */
export function aiSortingStatus(
  settings: Pick<Settings, 'ai'> | undefined,
  consent: Consent | undefined,
  providers: readonly AiProvider[] | undefined,
): AiSortingStatus {
  if (!settings || !consent) return { state: 'loading' };
  if (!settings.ai.background) return { state: 'off' };
  if (!consent.granted) return { state: 'needsConsent' };
  if (consent.needsReconsent) return { state: 'needsReconsent' };
  if (providers === undefined) return { state: 'loading' };
  const sortingProvider = settings.ai.features.sorting?.provider ?? DEFAULT_SORTING_PROVIDER;
  const row = providers.find(provider => provider.id === sortingProvider);
  if (row) {
    if (row.trainsOnInputs) {
      return { state: 'providerTrains', provider: row.id, label: row.label };
    }
    if (!row.keyOptional && row.keySource === 'none') {
      return { state: 'needsKey', provider: row.id, label: row.label };
    }
  }
  return { state: 'active' };
}

/** True when AI sorting is active (or still loading so labels never flicker on mount). */
export function isAiSortingActive(status: AiSortingStatus): boolean {
  return status.state === 'active' || status.state === 'loading';
}

let cachedProviders: readonly AiProvider[] | undefined;
let providerEpoch = 0;
const providerListeners = new Set<() => void>();

/** Tells open subscribers (Sidebar, Home) to re-read provider key status after a key change. */
export function notifyAiProvidersChanged(): void {
  providerEpoch += 1;
  cachedProviders = undefined;
  for (const listener of providerListeners) listener();
}

/** Subscribes to live settings, consent and provider key status to report whether AI sorting can run. */
export function useAiSortingStatus(): AiSortingStatus {
  const settings = useSettings();
  const consent = useConsent();
  const [providers, setProviders] = useState<readonly AiProvider[] | undefined>(cachedProviders);
  const [refreshTick, setRefreshTick] = useState(0);
  const sortingKey = settings
    ? `${settings.ai.background}:${settings.ai.features.sorting?.provider ?? ''}:${settings.ai.features.sorting?.model ?? ''}:${JSON.stringify(settings.ai.providers)}`
    : '';
  const consentKey = consent ? `${consent.granted}:${consent.needsReconsent}` : '';

  useEffect(() => {
    const bump = () => setRefreshTick(tick => tick + 1);
    providerListeners.add(bump);
    return () => {
      providerListeners.delete(bump);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const epoch = providerEpoch;
    void api.ai
      .providers({})
      .then(({ list }) => {
        if (!alive || epoch !== providerEpoch) return;
        cachedProviders = list;
        setProviders(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [sortingKey, consentKey, refreshTick]);

  return aiSortingStatus(settings, consent, providers);
}
