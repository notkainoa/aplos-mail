/**
 * The first run's kinds review over the engine (S6b): Home's records through `Record/home` and each answer saved as
 * one of your blocks through `Blocks/save`, so it shows in Settings → Blocks with its history. `onboardingPorts.ts`
 * hands these to the onboarding window.
 */
import type { Input, Output } from '@aplos/contract';
import type { DataClient } from './client';

export interface KindsCalls {
  readHome(page: Input<'Record/home'>): Promise<Output<'Record/home'>>;
  save(ref: Input<'Blocks/save'>['ref'], text: string): Promise<Output<'Blocks/save'>>;
}

export function createKindsCalls(client: Pick<DataClient, 'call'>): KindsCalls {
  return {
    readHome: page => client.call('Record/home', page),
    save: (ref, text) => client.call('Blocks/save', { ref, text }),
  };
}
