// Home's own store: a section that leaves the home order takes its rows' selection and errors along.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHomeStore,
  receivePage,
  setOrder,
} from '../../../src/renderer/screens/home/panel/homeStore';
import { homeRecord } from './homeFixtures';

test('a section that leaves the order clears its rows from the selection and the errors', () => {
  const store = createHomeStore();
  setOrder(store, ['needsYou', 'bigClients']);
  const kept = homeRecord(
    { name: 'Ada Example', subject: 'Lunch', job: 'ask', section: 'needsYou', treatment: 'line' },
    1,
  );
  const gone = homeRecord(
    { name: 'Bo Example', subject: 'Order', job: 'ask', section: 'bigClients', treatment: 'line' },
    2,
  );
  receivePage(store, 'needsYou', [kept], true);
  receivePage(store, 'bigClients', [gone], true);
  store.selected.add(kept.conversationId).add(gone.conversationId);
  store.errors.set(gone.conversationId, 'Couldn’t mark it done.');

  setOrder(store, ['needsYou']);
  assert.deepEqual([...store.selected], [kept.conversationId]);
  assert.equal(store.errors.has(gone.conversationId), false);
});
