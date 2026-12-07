import assert from 'node:assert/strict';
import test from 'node:test';
import { stubTransport, world } from './harness';

/** Live model lists as Groq and OpenAI answer them, through `Ai/models`. */
const lists: Record<string, string[]> = {
  // Groq lists its Whispers first, and one the curated table does not name.
  groq: ['whisper-large-v3', 'whisper-large-v3-turbo', 'openai/gpt-oss-120b'],
  // The host's OpenAI filter drops every transcribe model.
  openai: ['gpt-5-mini', 'gpt-5'],
};

const liveWorld = () =>
  world({
    ...stubTransport({}),
    models: provider => Promise.resolve({ list: lists[provider] ?? [], live: true }),
  });

test('Ai/models flags every speech model on a live list, so none is offered for text', async () => {
  const w = await liveWorld();
  const { list, live } = await w.call('Ai/models', { provider: 'groq' });
  assert.equal(live, true);
  assert.deepEqual(
    list.map(m => [m.id, m.stt === true]),
    [
      ['whisper-large-v3', true],
      ['whisper-large-v3-turbo', true],
      ['openai/gpt-oss-120b', false],
    ],
  );
  assert.equal(list.find(m => !m.stt)?.id, 'openai/gpt-oss-120b', 'the first text model');
});

test('Ai/models keeps the curated speech model a live list drops, so Voice can move to OpenAI', async () => {
  const w = await liveWorld();
  const { list } = await w.call('Ai/models', { provider: 'openai' });
  assert.deepEqual(
    list.map(m => m.id),
    ['gpt-5-mini', 'gpt-5', 'gpt-4o-mini-transcribe'],
  );
  assert.deepEqual(
    list.filter(m => m.stt).map(m => m.id),
    ['gpt-4o-mini-transcribe'],
  );
});
