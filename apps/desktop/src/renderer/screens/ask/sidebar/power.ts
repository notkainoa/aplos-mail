import type { Settings } from '@aplos/contract';
import type { AgentPower } from './ports';

/**
 * Your pick in the sidebar (Aplos's agent when unset). Aplos's needs an Ask model in Settings → AI that is ready
 * (`Ai/status`: its key is set); `askReady` is undefined until the status answers.
 */
export function powerOf(settings: Settings | undefined, askReady?: boolean): AgentPower | null {
  const agent = settings?.ai.agent ?? 'aplos';
  if (agent !== 'aplos') return { kind: agent };
  const model = settings?.ai.features.ask;
  if (!model?.provider || askReady === false) return null;
  return {
    kind: 'aplos',
    provider: model.provider,
    ...(model.model ? { model: model.model } : {}),
  };
}
