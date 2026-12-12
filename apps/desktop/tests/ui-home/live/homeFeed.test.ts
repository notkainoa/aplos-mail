// Home's feed over the engine's record calls: the `home` order, pages per section, and a re-read that turns a `Record`
// change into the protocol's added, moved and removed: only the named conversations, or the whole feed for an account.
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
  api.onFrame(changed => feed.changed(changed));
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

test('a change naming conversations reads only those again, never the whole feed', async () => {
  const { api, feed, seen } = start(largeHome(10_000));
  await feed.readSection('needsYou', undefined, 500);
  const pages = api.pages.length;
  const c0 = api.records.get('c0')!;
  api.write({ ...c0, short: 'A new short version from test.example.' });
  api.remove('c1');
  await settle();
  assert.deepEqual(api.pages.slice(pages), [{ limit: 1 }], 'only a one-record page, for the order');
  assert.deepEqual([...api.gets].sort(), ['c0', 'c1']);
  assert.deepEqual(
    seen.flat().map(c => c.change),
    ['moved', 'removed'],
  );
  const section = await feed.readSection(c0.section, undefined, 10_000);
  assert.ok(section.records.some(r => r.short === 'A new short version from test.example.'));
  assert.ok(!section.records.some(r => r.conversationId === 'c1'));
});

test('a named conversation lands in its section in newest-first order', async () => {
  const { api, feed } = start();
  const before = await feed.readSection('updates', undefined, 500);
  const newest = before.records[0]!;
  const moved = { ...api.records.get('c0')!, section: 'updates' };
  moved.headers = { ...moved.headers, date: newest.headers.date + 1 };
  api.write(moved);
  await settle();
  const after = await feed.readSection('updates', undefined, 500);
  assert.equal(after.records[0]?.conversationId, 'c0');
  assert.equal(after.records.length, before.records.length + 1);
});

test('a change naming an account reads the whole feed again', async () => {
  const { api, feed, seen } = start();
  await feed.readSection('needsYou', undefined, 500);
  const pages = api.pages.length;
  const c0 = api.records.get('c0')!;
  api.records.set('c0', { ...c0, section: 'updates' });
  api.changeAccount(c0.accountId);
  await settle();
  assert.ok(api.pages.length > pages, 'Record/home was read again');
  assert.deepEqual(api.gets, []);
  assert.deepEqual(
    seen
      .flat()
      .map(c => [c.change, c.change === 'removed' ? c.conversationId : c.record.conversationId]),
    [['moved', 'c0']],
  );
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

test('a failed incremental refresh recovers missed ids on the next change via full reread', async () => {
  const { api, feed, seen } = start();
  await feed.readSection('needsYou', undefined, 500);
  const c0 = api.records.get('c0')!;
  const c1 = api.records.get('c1')!;
  api.failHome = true;
  api.write({ ...c0, short: 'Updated during transient failure.' });
  await settle();
  assert.equal(seen.length, 0, 'failed incremental refresh emitted nothing');

  api.failHome = false;
  api.write({ ...c1, short: 'Second change triggers recovery.' });
  await settle();
  const updatedIds = seen
    .flat()
    .map(c => (c.change === 'removed' ? c.conversationId : c.record.conversationId));
  assert.ok(updatedIds.includes('c0'), 'c0 from the failed incremental refresh was recovered');
  assert.ok(updatedIds.includes('c1'), 'c1 from the subsequent change was delivered');
});

test('incremental refresh updates known() and never leaks an off-Home conversation from Record/get', async () => {
  const { api, feed, seen } = start();
  await feed.readSection('needsYou', undefined, 500);
  const c0 = api.records.get('c0')!;
  api.write({ ...c0, short: 'Updated summary.' });
  await settle();
  assert.equal(feed.known('c0')?.short, 'Updated summary.');

  // Simulate an archived/Done conversation: Record/get still returns it, but Record/home excludes it.
  const doneRecord = homeRecord(
    {
      name: 'Done Example',
      subject: 'Archived',
      job: 'ask',
      section: 'needsYou',
      treatment: 'line',
    },
    999,
  );
  const origGet = api.get.bind(api);
  api.get = async id => (id === doneRecord.conversationId ? doneRecord : origGet(id));
  seen.length = 0;
  feed.changed({ conversationIds: [doneRecord.conversationId], accountIds: [] });
  await settle();
  assert.equal(feed.known(doneRecord.conversationId), undefined);
  assert.equal(seen.length, 0);
});

test('needsYou preserves due-date order on in-place header updates and re-reads on section moves into needsYou', async () => {
  const dated = {
    ...homeRecord(
      { name: 'Due Example', subject: 'Soon', job: 'ask', section: 'needsYou', treatment: 'line' },
      1,
    ),
    headers: {
      from: { name: 'Due Example', address: 'due@test.example' },
      subject: 'Soon',
      date: 100,
      unread: true,
      messageCount: 1,
    },
    due: { date: '2026-12-01', source: 'user' },
  };
  const undated = {
    ...homeRecord(
      {
        name: 'Undated Example',
        subject: 'Newer',
        job: 'ask',
        section: 'needsYou',
        treatment: 'line',
      },
      2,
    ),
    headers: {
      from: { name: 'Undated Example', address: 'undated@test.example' },
      subject: 'Newer',
      date: 500,
      unread: true,
      messageCount: 1,
    },
  };
  const inUpdates = {
    ...homeRecord(
      {
        name: 'Updates Example',
        subject: 'Moved',
        job: 'ask',
        section: 'updates',
        treatment: 'line',
      },
      3,
    ),
    headers: {
      from: { name: 'Updates Example', address: 'up@test.example' },
      subject: 'Moved',
      date: 50,
      unread: false,
      messageCount: 1,
    },
    due: { date: '2026-11-30', source: 'user' },
  };
  const { api, feed } = start([dated, undated, inUpdates]);
  // Force fake Record/home to return dated before undated (matching engine due-date ordering).
  const origHome = api.home.bind(api);
  api.home = async args => {
    const page = await origHome(args);
    const needs = page.records
      .filter(r => r.section === 'needsYou')
      .sort((a, b) => {
        const da = (a as { due?: { date?: string } }).due?.date ?? '9999-99-99';
        const db = (b as { due?: { date?: string } }).due?.date ?? '9999-99-99';
        return da !== db ? (da < db ? -1 : 1) : b.headers.date - a.headers.date;
      });
    const rest = page.records.filter(r => r.section !== 'needsYou');
    return { ...page, records: [...needs, ...rest] };
  };
  const initial = await feed.readSection('needsYou', undefined, 50);
  assert.deepEqual(
    initial.records.map(r => r.conversationId),
    ['c1', 'c2'],
  );

  // Marking undated c2 read updates it in place in O(1) without moving it ahead of dated c1.
  const pagesBefore = api.pages.length;
  api.write({ ...undated, headers: { ...undated.headers, unread: false } });
  await settle();
  assert.deepEqual(api.pages.slice(pagesBefore), [{ limit: 1 }]);
  assert.deepEqual(
    (await feed.readSection('needsYou', undefined, 50)).records.map(r => r.conversationId),
    ['c1', 'c2'],
  );

  // Moving dated c3 from updates into needsYou falls back to Record/home so c3 sorts first by due date.
  api.write({ ...inUpdates, section: 'needsYou' });
  await settle();
  assert.deepEqual(
    (await feed.readSection('needsYou', undefined, 50)).records.map(r => r.conversationId),
    ['c3', 'c1', 'c2'],
  );
});
