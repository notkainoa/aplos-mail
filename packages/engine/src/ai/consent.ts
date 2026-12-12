import type { Settings } from '@aplos/contract';
import { defaultSettings } from '../runtime/settings';
import type { CommitExtension, CommitExtensionTx } from '../store/port';
import { StoreError } from '../store/port';

/**
 * The background-AI consent record (ARCH 8.3, eng-ai): one row per scope in `consent`, and the fingerprint it was
 * granted against in `meta.consent_key`. `Consent/get` reports `needsReconsent` when the fingerprint no longer
 * matches the live settings (FR-5, R2B-4): changing a background feature's provider, model or provider address host
 * asks again, without a write path through Settings ever knowing the consent table.
 */

/** The features background jobs run on: summaries, plans, and drafts for follow-ups (R2B-4). */
const backgroundFeatures = ['summaries', 'plans', 'drafts'] as const;

/** Sorting's default (the DECISIONS.md pair on Groq). */
const SORTING_DEFAULT = defaultSettings().ai.features.sorting!;

type Choice = { provider: string; model: string };
const same = (a: Choice, b: Choice) => a.provider === b.provider && a.model === b.model;

/** Sorting sends mail where it went before it had its own row (it followed Summaries; on Groq, the pair), so a grant
 * from then still covers it; anything else is a new place for mail to go and asks again. */
function sortingAsBefore(summaries: Choice, sorting: Choice): boolean {
  return summaries.provider === SORTING_DEFAULT.provider
    ? same(sorting, SORTING_DEFAULT)
    : same(sorting, summaries);
}

/** What a grant covers: each background feature's provider, model and that provider's address ORIGIN+path
 * (a scheme flip on one host, or a different path on a shared gateway, re-asks). */
export function consentKey(ai: Settings['ai']): string {
  const sorting = ai.features.sorting ?? SORTING_DEFAULT;
  const choices: Choice[] = backgroundFeatures.map(feature => ai.features[feature]);
  if (!sortingAsBefore(ai.features.summaries, sorting)) choices.push(sorting);
  return choices
    .map(({ provider, model }) => {
      const address = ai.providers[provider]?.address;
      let where = '';
      try {
        if (address) {
          const u = new URL(address);
          where = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
        }
      } catch {
        /* an empty or malformed address */
      }
      return `${provider}\u0000${model}\u0000${where}`;
    })
    .join('\u0001');
}

export const CONSENT_KEY_META = 'consent_key';

declare module '../store/port' {
  interface ExtensionWrites {
    consent: ConsentWrite;
  }
}

/** One `consent` write: the granted record, or `remove` to drop it. */
export interface ConsentWrite {
  kind: 'consent';
  scope: string;
  version?: number;
  provider?: string;
  model?: string;
  grantedAt?: number;
  remove?: boolean;
}

function apply(write: { kind: string }, tx: CommitExtensionTx): void {
  const w = write as ConsentWrite;
  const scope = w.scope;
  if (typeof scope !== 'string' || !scope || scope.length > 60)
    throw new StoreError('invalid', 'scope');
  if (w.remove) {
    if (tx.run('DELETE FROM consent WHERE scope = ?', scope).changes)
      tx.mark('Consent', scope, 'd');
    return;
  }
  tx.run(
    'INSERT OR REPLACE INTO consent(scope, version, provider, model, granted_at) VALUES(?, ?, ?, ?, ?)',
    scope,
    w.version ?? 0,
    w.provider ?? null,
    w.model ?? null,
    w.grantedAt ?? tx.now(),
  );
  tx.mark('Consent', scope, 'u');
}

export const consentExtension: CommitExtension = {
  lane: 'eng-ai',
  kinds: ['consent'],
  changeTypes: ['Consent'],
  apply,
};

export interface ConsentRow {
  [key: string]: string | number | null | Uint8Array;
  scope: string;
  version: number;
  provider: string | null;
  model: string | null;
  granted_at: number | null;
}
