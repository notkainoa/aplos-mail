/**
 * Host end-to-end test for Check my work and Block preview on open against the REAL engine,
 * real SQLite store, and real `nodeBlockFiles` loader (Track S8b: `next-6-s8b-check-live`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@aplos/contract/client';
import type { BlocksSnapshot } from '@aplos/contract';
import { createEngine, laneExtensions } from '../../../packages/engine/src/index';
import type { RecordWrite } from '../../../packages/engine/src/ai/record';
import { fakeClock } from '../../../packages/engine/src/clock/module';
import { createLogger } from '../../../packages/engine/src/diag/log';
import { openStore, type StorePort } from '../../../packages/engine/src/store';
import {
  ACCOUNT,
  T0,
  accountWrite,
  folderWrites,
  msg,
} from '../../../packages/engine/tests/store/helpers';
import { nodeBlockFiles } from '../src/host/blocks/files';
import { openSqlite } from '../src/host/sqlite';
import { renderScreen } from '../src/renderer/App';
import {
  createLiveBlockPreviewPort,
  createLiveCheckPort,
  type LiveCheckUndo,
} from '../src/renderer/screens/check';
import { createAppRegistry } from '../src/renderer/commands';
import { context } from '../src/renderer/commands/testing';
import { closeSheet, openBlockPreview } from '../src/renderer/shell';
import { shellRegistryFor } from '../src/renderer/shell/ShellRegistry';
import { getScreen, setScreen } from '../src/renderer/shell/store-route';
import { getSheet } from '../src/renderer/shell/store-sheet';

const SOCCER_BLOCK = '{ "title": "Soccer", "match": { "sender": "coach@club.example" } }\n';

async function liveWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'aplos-check-live-'));
  const dbPath = join(dir, 'mail.db');
  const blocksDir = join(dir, 'blocks');
  const clock = fakeClock(T0);
  const log = createLogger({ sink: { write: () => undefined }, salt: 's', clock });
  const store = openStore(openSqlite(dbPath), {
    now: () => clock.now(),
    extensions: laneExtensions(),
  });
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });

  const engine = await createEngine({
    store,
    clock,
    log,
    ports: { blockFiles: { user: nodeBlockFiles(blocksDir) } },
  });
  const session = engine.connect();
  const client = createClient(session);

  return {
    blocksDir,
    store,
    client,
    async cleanup() {
      session.close();
      await engine.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function seedRecords(store: StorePort) {
  store.commit({
    opId: 'seed-mail',
    origin: 'sync',
    writes: [
      msg('m-hidden', 't-hidden', 1),
      msg('m-short', 't-short', 2),
      msg('m-unsure', 't-unsure', 3),
      msg('m-ok', 't-ok', 4),
    ],
  });

  const writes: RecordWrite[] = [
    {
      kind: 'record',
      accountId: ACCOUNT,
      remoteThreadId: 't-hidden',
      decidedFrom: 'm-hidden',
      job: 'other',
      mailKind: 'promo',
      section: 'everythingElse',
      treatment: 'hidden',
      why: 'Marketing newsletter from shop.example',
      sure: true,
      decidedBy: 'decisions',
      model: 'test-model',
    },
    {
      kind: 'record',
      accountId: ACCOUNT,
      remoteThreadId: 't-short',
      decidedFrom: 'm-short',
      job: 'update',
      mailKind: 'shipping',
      section: 'updates',
      treatment: 'brief',
      short: 'Arriving Thursday',
      why: 'Shipping status shortened to one line',
      sure: true,
      decidedBy: 'decisions',
      model: 'test-model',
    },
    {
      kind: 'record',
      accountId: ACCOUNT,
      remoteThreadId: 't-unsure',
      decidedFrom: 'm-unsure',
      job: 'other',
      mailKind: 'personal',
      section: 'newPeople',
      treatment: 'full',
      why: 'First message from studio@craft.example',
      sure: false,
      decidedBy: 'decisions',
      model: 'test-model',
    },
    {
      kind: 'record',
      accountId: ACCOUNT,
      remoteThreadId: 't-ok',
      decidedFrom: 'm-ok',
      job: 'other',
      mailKind: 'personal',
      section: 'needsYou',
      treatment: 'full',
      why: 'Direct question from alex@studio.example',
      sure: true,
      decidedBy: 'decisions',
      model: 'test-model',
    },
  ];
  store.commit({ opId: 'seed-records', origin: 'local', writes });
}

test('Check my work reads real records via Record/home and corrects + undoes via Record/get, Record/correct, Record/undo', async t => {
  const world = await liveWorld();
  t.after(() => world.cleanup());
  seedRecords(world.store);

  const undos: LiveCheckUndo[] = [];
  const port = createLiveCheckPort(world.client, {
    onUndoable: entry => undos.push(entry),
  });

  const items = await port.listRecent();
  assert.equal(items.length, 3);
  assert.deepEqual(Object.fromEntries(items.map(i => [i.record.conversationId, i.kind])), {
    [`${ACCOUNT}:t-unsure`]: 'unsure',
    [`${ACCOUNT}:t-short`]: 'shortened',
    [`${ACCOUNT}:t-hidden`]: 'hidden',
  });

  const hiddenId = `${ACCOUNT}:t-hidden`;
  const shown = await port.applyCorrection('op-show-1', hiddenId, {
    kind: 'showOnHome',
    section: 'needsYou',
    treatment: 'full',
  });
  assert.equal(shown.ok, true);
  assert.equal(undos.length, 1);

  const afterShow = await port.getRecord(hiddenId);
  assert.equal(afterShow.section, 'needsYou');
  assert.equal(afterShow.treatment, 'full');
  assert.equal(afterShow.decidedBy, 'you');

  await undos[0]!.undo();
  const afterUndo = await port.getRecord(hiddenId);
  assert.equal(afterUndo.section, 'everythingElse');
  assert.equal(afterUndo.treatment, 'hidden');

  const shortId = `${ACCOUNT}:t-short`;
  const expanded = await port.applyCorrection('op-full-1', shortId, {
    kind: 'showFull',
    treatment: 'full',
  });
  assert.equal(expanded.ok, true);
  const afterFull = await port.getRecord(shortId);
  assert.equal(afterFull.section, 'updates');
  assert.equal(afterFull.treatment, 'full');
  assert.equal(afterFull.decidedBy, 'you');
});

test('Block preview runs the real loader schema check, writes nothing before Add, and Add writes with history and Undo', async t => {
  const world = await liveWorld();
  t.after(() => world.cleanup());

  const ref = { kind: 'section', name: 'Soccer' } as const;
  const blockFile = join(world.blocksDir, 'sections', 'Soccer.json');

  const badPort = createLiveBlockPreviewPort(world.client, {
    ref,
    text: '{"title":"Soccer","match":{"sender":42}}',
    change: 'shared',
  });
  const badPreview = await badPort.preview('bad-soccer');
  assert.ok(badPreview.invalidReason && badPreview.invalidReason.length > 0);
  assert.equal(existsSync(blockFile), false);

  const undos: LiveCheckUndo[] = [];
  let closed = 0;
  const port = createLiveBlockPreviewPort(
    world.client,
    { ref, text: SOCCER_BLOCK, change: 'shared', fileName: 'Soccer.json' },
    {
      onUndoable: entry => undos.push(entry),
      onClose: () => {
        closed += 1;
      },
    },
  );

  const preview = await port.preview('shared-soccer');
  assert.equal(preview.invalidReason, undefined);
  assert.match(preview.summary, /coach@club\.example/);
  assert.equal(preview.speed, 'immediate');
  assert.equal(existsSync(blockFile), false);

  const canceled = await port.cancel!('shared-soccer');
  assert.equal(canceled.ok, true);
  assert.equal(closed, 1);
  assert.equal(existsSync(blockFile), false);

  const added = await port.add!('shared-soccer', 'op-add-soccer');
  assert.equal(added.ok, true);
  assert.ok(port.lastKeptVersion());
  assert.equal(existsSync(blockFile), true);
  assert.equal(undos.length, 1);

  const snapshotAfterAdd = (await world.client.call('Blocks/read', {})) as BlocksSnapshot;
  assert.equal(snapshotAfterAdd.blocks.find(b => b.name === 'Soccer')?.origin, 'yours');

  await undos[0]!.undo();
  assert.equal(existsSync(blockFile), false);
  const snapshotAfterUndo = (await world.client.call('Blocks/read', {})) as BlocksSnapshot;
  assert.equal(
    snapshotAfterUndo.blocks.find(b => b.name === 'Soccer'),
    undefined,
  );
});

test('App routes Check my work and shell opens Block preview sheet', async t => {
  const world = await liveWorld();
  t.after(() => {
    closeSheet();
    return world.cleanup();
  });

  const screen = renderScreen(world.client, { label: 'Check my work' });
  assert.ok(screen !== undefined && screen !== null);

  setScreen('home');
  const shell = shellRegistryFor(createAppRegistry());
  const run = shell.registry.run('nav.check', context(['global']));
  assert.equal(run.status, 'ran');
  assert.deepEqual(getScreen(), { label: 'Check my work' });
  setScreen('home');

  openBlockPreview({
    ref: { kind: 'section', name: 'Soccer' },
    text: SOCCER_BLOCK,
    change: 'shared',
    fileName: 'Soccer.json',
  });
  const sheet = getSheet();
  assert.equal(sheet?.name, 'blockPreview');
  assert.ok(sheet?.name === 'blockPreview' && 'ref' in sheet.args);
  assert.equal(sheet.args.ref.name, 'Soccer');
  assert.equal(sheet.args.change, 'shared');
  closeSheet();
  assert.equal(getSheet(), null);
});
