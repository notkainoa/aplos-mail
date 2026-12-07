import assert from 'node:assert/strict';
import test from 'node:test';
import { ContractError } from '@aplos/contract/contract-error';
import { AiCallError } from '../../src/ai/host';
import { stubTransport, world } from './harness';

const UNLOCK = 'Unlock macOS secure credential storage to save keys.';

test("Ai/setKey and Ai/removeKey answer the key store's refusal, not internal", async () => {
  const w = await world({
    ...stubTransport({}),
    setKey: () => Promise.reject(new AiCallError('unavailable', UNLOCK)),
    removeKey: () =>
      Promise.reject(new AiCallError('invalid', 'That does not look like an API key.')),
  });
  await assert.rejects(
    () => w.call('Ai/setKey', { provider: 'groq', key: 'made-up-test-key' }),
    (e: unknown) => e instanceof ContractError && e.type === 'unavailable' && e.message === UNLOCK,
  );
  await assert.rejects(
    () => w.call('Ai/removeKey', { provider: 'groq' }),
    (e: unknown) => e instanceof ContractError && e.type === 'invalid',
  );
});
