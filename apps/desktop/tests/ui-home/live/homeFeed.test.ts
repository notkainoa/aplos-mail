// Home's feed over the engine's record calls: the `home` order, pages per section, and a re-read that turns a `Record`
// state change into the protocol's added, moved and removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import type { RecordChange } from '@aplos/contract/panels/protocol';
import { createHomeFeed } from '../../../src/renderer/screens/home/live/homeFeed';
import { homeRecord, largeHome, sampleHome } from '../panel/homeFixtures';
import { createFakeRecordApi } from './fakeRecordApi';

async function settle() {
  for (let i = 0; i < 20; i += 1) await (i % 2 ? tick() : delay(0));
}

function start(seed = sampleHome()) {
  const api = createFakeRecordApi(seed);
  const feed = createHomeFeed(api, 0);
  const seen: RecordChange[][] = [];
  feed.onChange(changes => void seen.push(changes));
  api.onFrame(() => feed.changed());
  return { api, feed, seen };
}

test('the order is the home block’s, then sections only a record names, by name', async () => {
  const extra = {
    name: 'Bill Example',
    subject: 'Invoice',
    job: 'record',
    section: 'receipts',
    treatment: 'line',
  } as const;
  const { feed } = start([...sampleHome(), homeRecord(extra, 50)]);
  assert.deepEqual(await feed.order(), [
    'needsYou',
    'updates',
    'newPeople',
    'waitingOn',
    'receipts',
  ]);
});

test('a new home order is told once, when a read finds it', async () => {
  const { api, feed } = start();
  const told: (readonly string[])[] = [];
  feed.onSections(order => void told.push(order));
  assert.equal(feed.sections(), undefined);
  await feed.order();
  api.write({ ...api.records.get('c0')!, short: 'Same order.' });
  await settle();
  api.order = ['updates', 'needsYou', 'newPeople', 'waitingOn'];
  api.write({ ...api.records.get('c0')!, short: 'New order.' });
  await settle();
  assert.deepEqual(told, [
    ['needsYou', 'updates', 'newPeople', 'waitingOn'],
    ['updates', 'needsYou', 'newPeople', 'waitingOn'],
  ]);
});

test('a section is served in pages, each cursor the last conversation', async () => {
  const { api, feed } = start(largeHome(10_000));
  const needs = [...api.records.values()].filter(r => r.section === 'needsYou').length;
  let after: string | undefined;
  let seen = 0;
  do {
    const page = await feed.readSection('needsYou', after, 500);
    assert.ok(page.records.length <= 500);
    seen += page.records.length;
    after = page.next;
  } while (after);
  assert.equal(seen, needs);
  assert.equal(api.pages.length, 10, 'the feed was read once, in pages of 1,000');
});

test('a Record change becomes added, moved with its old section, and removed', async () => {
  const { api, feed, seen } = start();
  await feed.readSection('needsYou', undefined, 500);
  const c0 = api.records.get('c0')!;
  api.write({ ...c0, section: 'updates' });
  api.remove('c1');
  const fresh = {
    name: 'New Example',
    subject: 'Hi',
    job: 'ask',
    section: 'needsYou',
    treatment: 'line',
  } as const;
  api.write(homeRecord(fresh, 99));
  await settle();
  const all = seen.flat();
  assert.deepEqual(
    all
      .map(c => [c.change, c.change === 'removed' ? c.conversationId : c.record.conversationId])
      .sort((a, b) => a[1]!.localeCompare(b[1]!)),
    [
      ['moved', 'c0'],
      ['removed', 'c1'],
      ['added', 'c99'],
    ],
  );
  const moved = all.find(c => c.change === 'moved');
  assert.equal(moved?.change === 'moved' && moved.from, c0.section);
  assert.ok(api.pages.length <= 3, 'changes while it reads are read once more, not once each');
});

test('a correction keeps what it does not change, and a refusal says so plainly', async () => {
  const { api, feed, seen } = start();
  const c0 = api.records.get('c0')!;
  assert.deepEqual(
    await feed.correct({ op: 'correct', conversationId: 'c0', section: 'updates' }),
    { ok: true },
  );
  assert.deepEqual(api.fixes[0], {
    conversationId: 'c0',
    section: 'updates',
    treatment: c0.treatment,
  });
  await settle();
  assert.ok(seen.flat().some(c => c.change === 'moved' && c.record.conversationId === 'c0'));
  api.refuseFixes = true;
  assert.deepEqual(await feed.correct({ op: 'correct', conversationId: 'c1', treatment: 'line' }), {
    ok: false,
    reason: 'Couldn’t change how it’s shown.',
  });
});

test('a failed read is not kept: the next section read, or a Record change, reads again', async () => {
  const { api, feed, seen } = start();
  api.failHome = true;
  await assert.rejects(feed.readSection('needsYou', undefined, 50), /engine away/);
  api.failHome = false;
  assert.ok((await feed.readSection('needsYou', undefined, 50)).records.length > 0);

  const other = start();
  other.api.failHome = true;
  await assert.rejects(other.feed.order(), /engine away/);
  other.api.failHome = false;
  other.api.remove('c0');
  await settle();
  assert.equal((await other.feed.order()).length, 4, 'the change read the feed again');
  assert.equal(seen.length, 0);
});
