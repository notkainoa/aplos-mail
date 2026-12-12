/**
 * Background AI consent target, re-review state and switch planning for Settings → AI.
 * Mirrors `packages/engine/src/ai/impl/consent-methods.ts` so the consent card and `Consent/grant`
 * always agree on the provider and model shown, including when Sorting uses a cloud or changed pick.
 */
import type { AiProvider, Consent, Settings } from '../../data';
import type { ProviderId } from '../../ui/props';
import { PROVIDER_NAMES } from '../../ui/settings/names';
import { choiceOf, DEFAULT_SORTING } from './sorting';

/** The features background jobs run on (mirrors `consent-methods.ts`). */
const BACKGROUND_FEATURES = ['summaries', 'sorting', 'plans', 'drafts'] as const;

type FeatureChoiceRef = { readonly provider: string; readonly model: string };

function isLocalProvider(providerId: string, providers?: readonly AiProvider[]): boolean {
  if (providers) return providers.find(p => p.id === providerId)?.local === true;
  return providerId === 'ollama' || providerId === 'lmstudio';
}

function sameChoice(a: FeatureChoiceRef, b: FeatureChoiceRef): boolean {
  return a.provider === b.provider && a.model === b.model;
}

function sortingDiffersFromGranted(
  summaries: FeatureChoiceRef,
  sorting: FeatureChoiceRef,
  granted: FeatureChoiceRef,
): boolean {
  if (sameChoice(sorting, granted)) return false;
  if (
    summaries.provider === DEFAULT_SORTING.provider &&
    granted.provider === DEFAULT_SORTING.provider &&
    sameChoice(sorting, DEFAULT_SORTING)
  ) {
    return false;
  }
  return true;
}

/**
 * The provider and model the background consent card shows and `Consent/grant` binds to.
 * When re-consent is needed after a background feature moved to another provider (or Sorting changed model),
 * surfaces that feature (preferring a cloud provider over a local one). When Summaries is local while another
 * background feature is cloud, surfaces the cloud provider so mail leaving this Mac is never hidden.
 */
export function backgroundConsentTarget(
  consent: Consent | undefined,
  settings: Pick<Settings, 'ai'>,
  providers?: readonly AiProvider[],
): FeatureChoiceRef {
  const summaries = settings.ai.features.summaries;
  const sorting = choiceOf(settings.ai.features, 'sorting');
  const choices = BACKGROUND_FEATURES.map(feature => ({
    feature,
    choice: choiceOf(settings.ai.features, feature),
  }));
  const isCloud = (provider: string) => !isLocalProvider(provider, providers);

  if (consent?.granted && consent.needsReconsent && consent.provider && consent.model) {
    const granted = { provider: consent.provider, model: consent.model };
    const otherProvider = choices.filter(({ choice }) => choice.provider !== granted.provider);
    const otherCloud = otherProvider.find(({ choice }) => isCloud(choice.provider));
    if (otherCloud) return otherCloud.choice;
    if (otherProvider.length > 0) return otherProvider[0]!.choice;
    if (!sameChoice(summaries, granted)) return summaries;
    if (sortingDiffersFromGranted(summaries, sorting, granted)) return sorting;
  }

  if (!isCloud(summaries.provider)) {
    const cloud = choices.find(({ choice }) => isCloud(choice.provider));
    if (cloud) return cloud.choice;
  }
  return summaries;
}

/** True only when every background feature stays on this Mac (controls the consent card's local note). */
export function backgroundAllLocal(
  settings: Pick<Settings, 'ai'>,
  providers?: readonly AiProvider[],
): boolean {
  return BACKGROUND_FEATURES.every(feature =>
    isLocalProvider(choiceOf(settings.ai.features, feature).provider, providers),
  );
}

export type ConsentView =
  /** Background AI is on and agreed to. */
  | { readonly state: 'granted' }
  /** The provider, model or address changed since the owner agreed: summaries wait for the card (ARCH 8.3). */
  | { readonly state: 'review'; readonly provider: string; readonly model: string }
  /** Never agreed, or withdrawn. */
  | { readonly state: 'off' };

/** The consent state for the background switch: `review` carries the provider and model the card must show. */
export function consentView(
  consent: Consent | undefined,
  settings: Pick<Settings, 'ai'>,
  providers?: readonly AiProvider[],
): ConsentView {
  if (!consent || !consent.granted) return { state: 'off' };
  if (consent.needsReconsent) {
    const target = backgroundConsentTarget(consent, settings, providers);
    return { state: 'review', provider: target.provider, model: target.model };
  }
  return { state: 'granted' };
}

/** What turning the background switch does: on needs the card unless consent already stands; off also withdraws consent. */
export function backgroundPlan(
  consent: Consent | undefined,
  on: boolean,
): readonly ('openCard' | 'enable' | 'disable' | 'revoke')[] {
  if (!on) return ['disable', 'revoke'];
  const standing = consent?.granted === true && !consent.needsReconsent;
  return standing ? ['enable'] : ['openCard'];
}

/** The sentence beside the switch, naming the background providers live. */
export function backgroundLine(settings: Pick<Settings, 'ai'>): string {
  const names: string[] = [];
  for (const feature of BACKGROUND_FEATURES) {
    const id = choiceOf(settings.ai.features, feature).provider;
    const name = PROVIDER_NAMES[id as ProviderId] ?? id;
    if (!names.includes(name)) names.push(name);
  }
  const joined =
    names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `Reads new mail as it arrives and sends it to ${joined}.`;
}

/** What the consent card says is sent (DESIGN 7.11). */
export const CONSENT_SENT =
  'The sender, subject and text of each new email, so it can write a one-line summary. Attachments are not sent.';
