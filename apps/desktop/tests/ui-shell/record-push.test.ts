/**
 * The panel's record push against the real engine's frames (the Devin Review stale-read regression): a header-only
 * mark-read names its conversation in `Record/changed` (J4g), reaching the panel even when coalesced in the same
 * window as an unrelated mail commit.
 * Run: cd apps/desktop && npx tsx --test tests/ui-shell/record-push.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { RecordChange } from '@aplos/contract/panels/protocol';
import {
  createEngine,
  laneExtensions,
  STATE_COALESCE_MS,
} from '../../../../packages/engine/src/index';
import { createLogger } from '../../../../packages/engine/src/diag/log';
import { openStore } from '../../../../packages/engine/src/store';
import { manualClock } from '../../../../packages/engine/tests/runtime.helpers';
import {
  ACCOUNT,
  accountWrite,
  folderWrites,
  msg,
  tempDb,
} from '../../../../packages/engine/tests/store/helpers';
import { api } from '../../src/renderer/data';
import { connectDataLayer } from '../../src/renderer/data/connect';
import { createManualScheduler, createManualTimers } from '../../src/renderer/data/scheduler';
import { createAppPanelCore, dataPanelPorts } from '../../src/renderer/shell/panels/core';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('real engine: a corrected conversation marked read reaches the panel before unrelated named mail', async () => {
  const file = tempDb();
  const clock = manualClock();
  const store = openStore(file.open(), {
    now: () => clock.now(),
    extensions: laneExtensions(),
  });
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  store.commit({ opId: 'mail', origin: 'sync', writes: [msg('m1', 't1', 1)] });
  store.commit({
    opId: 'correct',
    origin: 'local',
    writes: [
      {
        kind: 'correction',
        accountId: ACCOUNT,
        remoteThreadId: 't1',
        job: 'update',
        section: 'needsYou',
        treatment: 'full',
      },
    ],
  });
  const log = createLogger({ sink: { write: () => undefined }, salt: 'record-push', clock });
  const engine = await createEngine({ store, clock, log });
  const connection = connectDataLayer({
    session: engine.connect(),
    scheduler: createManualScheduler(),
    timers: createManualTimers(clock.now()),
  });
  try {
    const core = createAppPanelCore(dataPanelPorts());
    const page = await core.readSection('needsYou', undefined, 50);
    const id = `${ACCOUNT}:t1`;
    assert.deepEqual(
      page.records.map(record => record.conversationId),
      [id],
    );
    assert.equal(page.records[0]?.decidedBy, 'you');
    assert.equal(page.records[0]?.headers.unread, true);

    const heard: RecordChange[][] = [];
    core.onChange(changes => heard.push(changes));
    const act = api.thread.act({ opId: 'read-c1', ids: [id], action: { type: 'read' } });
    await act.receipt;
    clock.advance(STATE_COALESCE_MS);
    await tick();
    const moved = heard.flat()[0];
    assert.equal(moved?.change, 'moved');
    if (moved?.change === 'moved') {
      assert.equal(moved.record.conversationId, id);
      assert.equal(moved.record.headers.unread, false);
    }

    heard.length = 0;
    engine.services.store.commit({
      opId: 'new-mail',
      origin: 'sync',
      writes: [msg('m2', 't2', 2)],
    });
    clock.advance(STATE_COALESCE_MS);
    await tick();
    assert.deepEqual(
      heard,
      [],
      'the unrelated new record is named but was never seen by the panel',
    );
    heard.length = 0;
    const unreadAct = api.thread.act({ opId: 'unread-c1', ids: [id], action: { type: 'unread' } });
    await unreadAct.receipt;
    engine.services.store.commit({
      opId: 'new-mail-same-window',
      origin: 'sync',
      writes: [msg('m3', 't3', 3)],
    });
    clock.advance(STATE_COALESCE_MS);
    await tick();
    const coalesced = (heard as RecordChange[][]).flat().find(c => c.change === 'moved');
    assert.equal(coalesced?.change, 'moved');
    if (coalesced?.change === 'moved') {
      assert.equal(coalesced.record.conversationId, id);
      assert.equal(coalesced.record.headers.unread, true);
    }
  } finally {
    connection.close();
    await engine.close();
    store.close();
    file.cleanup();
  }
});
