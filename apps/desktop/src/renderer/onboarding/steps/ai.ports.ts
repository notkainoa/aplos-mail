/**
 * The AI step's calls (DESIGN 7.11 step 3), over the same data surface Settings → AI uses: the provider table, a
 * provider's models, saving a key to the Keychain-backed vault (`Ai/setKey`, never echoed back or logged), testing it,
 * the feature choice and the background consent. The window passes the real data API; the preview and tests pass
 * their own.
 */
import type { Input, Output } from '../../data';
import type { DataApi } from '../../data/data-api';

/** The calls the AI step makes. */
export interface AiPorts {
  providers(): Promise<Output<'Ai/providers'>>;
  models(input: Input<'Ai/models'>): Promise<Output<'Ai/models'>>;
  setKey(input: Input<'Ai/setKey'>): Promise<Output<'Ai/setKey'>>;
  testKey(input: Input<'Ai/testKey'>): Promise<Output<'Ai/testKey'>>;
  setSettings(patch: Input<'Settings/set'>['patch']): Promise<unknown>;
  grantConsent(input: Input<'Consent/grant'>): Promise<unknown>;
}

/** The part of the data API the step reads and writes. */
export interface AiApi {
  readonly ai: Pick<DataApi['ai'], 'providers' | 'models' | 'setKey' | 'testKey'>;
  readonly settings: Pick<DataApi['settings'], 'set'>;
  readonly consent: Pick<DataApi['consent'], 'grant'>;
}

/** The step's ports over a data API; each call reads `data` when it runs, so a runtime installed later is used. */
export function aiPortsFrom(data: AiApi): AiPorts {
  return {
    providers: () => data.ai.providers({}),
    models: input => data.ai.models(input),
    setKey: input => data.ai.setKey(input),
    testKey: input => data.ai.testKey(input),
    setSettings: patch => data.settings.set({ patch }),
    grantConsent: input => data.consent.grant(input),
  };
}
