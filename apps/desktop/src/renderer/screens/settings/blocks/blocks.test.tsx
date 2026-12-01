// Settings → Blocks against the fake source: listing ours and yours, Reset on an edited default, skipped files with
// their reason, history and Undo, and a refusal putting the change back with Retry.
// Run: npx tsx --test 'src/renderer/screens/settings/blocks/*.test.tsx' (from apps/desktop)
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BlocksPage, type BlocksPageActions } from './BlocksPage';
import { createBlocksController, type BlocksController } from './controller';
import { createFakeBlocksSource, type FakeBlocksSource } from './fake';
import { applyPending, canReset, filePath, sameRef } from './model';
import { DEFAULTS, HISTORY, SNAPSHOT, WITH_BROKEN } from './preview/fixtures';
import type { BlockRef, BlocksSnapshot, BlockVersion } from './source';

interface Undo {
  readonly message: string;
  readonly undo: () => void;
}

function setup(
  snapshot: BlocksSnapshot = SNAPSHOT,
  history: Readonly<Record<string, readonly BlockVersion[]>> = HISTORY,
): {
  source: FakeBlocksSource;
  controller: BlocksController;
  undos: Undo[];
} {
  const source = createFakeBlocksSource({ snapshot, history, defaults: DEFAULTS });
  const undos: Undo[] = [];
  const controller = createBlocksController(source, {
    undoLine: (message, undo) => undos.push({ message, undo }),
  });
  return { source, controller, undos };
}

const NOOP: BlocksPageActions = {
  reload: () => {},
  reset: () => {},
  openHistory: () => {},
  closeHistory: () => {},
  restore: () => {},
};

const html = (controller: BlocksController): string =>
  renderToStaticMarkup(<BlocksPage state={controller.getState()} actions={NOOP} />);

const PEOPLE: BlockRef = { kind: 'section', name: 'people' };
const SHOP: BlockRef = { kind: 'rule', name: 'shop-archive' };
const flush = () => new Promise(resolve => setImmediate(resolve));

describe('Settings → Blocks', () => {
  test('lists every kind in order, ours and yours, with Reset only on an edited default', async () => {
    const { controller } = setup();
    await controller.load();
    const page = html(controller);
    const groups = ['Sections', 'Treatments', 'Rules', 'Themes', 'Keys'].map(g =>
      page.indexOf(`>${g}<`),
    );
    assert.ok(
      groups.every(i => i > 0),
      'every group is drawn',
    );
    assert.deepEqual(
      [...groups].sort((a, b) => a - b),
      groups,
      'groups keep their order',
    );
    for (const tag of ['Default', 'Yours', 'Edited']) assert.match(page, new RegExp(`>${tag}<`));
    assert.equal(
      page.match(/>Reset</g)?.length,
      2,
      'Reset on People and the edited keys, nowhere else',
    );
    assert.match(page, /Aplos updated the original/);
    assert.doesNotMatch(page, /Skipped files/);
  });

  test('a skipped file shows its plain reason and the rest still loads', async () => {
    const { controller } = setup(WITH_BROKEN);
    await controller.load();
    const page = html(controller);
    assert.match(page, /Skipped files/);
    assert.match(page, /Home keeps working without them/);
    assert.match(page, /keys\/vim\.json/);
    assert.match(page, /A key is used twice in Lists: J\./);
    assert.match(page, /Using the default/, 'a broken copy of ours says ours runs instead');
    assert.match(page, />Needs you</, 'the other blocks are still listed');
    assert.ok(!/Error|stack|at Object\./.test(page), 'no raw error text');
  });

  test('Reset draws at once, then the engine confirms and Undo puts the copy back', async () => {
    const { source, controller, undos } = setup();
    await controller.load();
    const pending = controller.reset(PEOPLE);
    assert.equal(
      controller.getState().snapshot?.blocks.find(b => b.name === 'people')?.origin,
      'ours',
      'drawn before the answer',
    );
    await pending;
    assert.deepEqual(source.calls.slice(-2), ['reset section:people', 'read']);
    assert.equal(undos.length, 1);
    assert.equal(undos[0]?.message, 'People is back to the default');
    undos[0]?.undo();
    await flush();
    await flush();
    const people = source.current().blocks.find(b => b.name === 'people');
    assert.equal(people?.origin, 'edited');
    assert.equal(people?.summary, 'Mail from people you have written to, and from team.example');
    assert.equal(undos[1]?.message, 'People is back to how it was');
  });

  test('a refused write goes back and shows the reason with Retry', async () => {
    const { source, controller } = setup();
    await controller.load();
    source.refuseNext('The data folder is read-only. Nothing changed.');
    await controller.reset(PEOPLE);
    const state = controller.getState();
    assert.equal(state.snapshot?.blocks.find(b => b.name === 'people')?.origin, 'edited');
    assert.equal(
      state.failures['section:people']?.reason,
      'The data folder is read-only. Nothing changed.',
    );
    assert.match(html(controller), /The data folder is read-only/);
    assert.match(html(controller), />Try again</);
    state.failures['section:people']?.retry();
    await flush();
    await flush();
    assert.equal(controller.getState().failures['section:people'], undefined);
    assert.equal(source.current().blocks.find(b => b.name === 'people')?.origin, 'ours');
  });

  test('history lists the file’s versions newest first and restoring one offers Undo', async () => {
    const { source, controller, undos } = setup();
    await controller.load();
    await controller.openHistory(SHOP);
    const view = controller.getState().history;
    assert.equal(view?.versions?.length, 2);
    const page = html(controller);
    assert.match(page, /History of shop-archive/);
    assert.match(page, /Earlier versions of rules\/shop-archive\.json, newest first\./);
    assert.ok(page.indexOf('Undo last change') < page.indexOf('>Restore<'));
    const oldest = view?.versions?.[1];
    assert.ok(oldest);
    await controller.restore(SHOP, oldest);
    assert.equal(controller.getState().history, null, 'the dialog closes');
    assert.equal(
      source.current().blocks.find(b => b.name === 'shop-archive')?.summary,
      'Labels mail from shop.example Shopping',
    );
    assert.match(undos[0]?.message ?? '', /^shop-archive is back to the version from /);
  });

  test('Reset brings back the default’s own summary', async () => {
    const { source, controller } = setup();
    await controller.load();
    await controller.reset(PEOPLE);
    const people = source.current().blocks.find(b => sameRef(b, PEOPLE));
    assert.equal(people?.origin, 'ours');
    assert.equal(people?.summary, 'Mail from people you have written to');
  });

  test('restoring a version that was itself broken puts the file back in Skipped files', async () => {
    const { source, controller } = setup(SNAPSHOT, {
      'section:people': [{ id: 'people-broken', savedAt: 1 }],
    });
    await controller.load();
    await controller.restore(PEOPLE, { id: 'people-broken', savedAt: 1 });
    const now = source.current();
    assert.equal(now.blocks.find(b => sameRef(b, PEOPLE))?.origin, 'ours');
    assert.equal(now.broken.find(b => sameRef(b, PEOPLE))?.fallback, 'ours');
  });

  test('a failed read says Home keeps working and offers Retry', async () => {
    const { source, controller } = setup();
    source.failNextRead();
    await controller.load();
    assert.match(html(controller), /Home keeps working/);
    await controller.load();
    assert.equal(controller.getState().readError, undefined);
    assert.ok(controller.getState().snapshot);
  });

  test('a file change on disk redraws the list', async () => {
    const { source, controller } = setup();
    await controller.load();
    source.emit(WITH_BROKEN);
    assert.equal(controller.getState().snapshot?.broken.length, 4);
    controller.dispose();
    source.emit(SNAPSHOT);
    assert.equal(controller.getState().snapshot?.broken.length, 4, 'disposed: no longer listening');
  });

  test('model: file paths, Reset rule and the optimistic overlay', () => {
    assert.equal(filePath({ kind: 'keys', name: 'vim' }), 'keys/vim.json');
    assert.equal(filePath({ kind: 'home', name: 'home' }), 'home.json');
    assert.equal(canReset(SNAPSHOT.blocks[0]!), false, 'ours alone has nothing to reset');
    assert.equal(canReset(WITH_BROKEN.broken[3]!), true, 'a broken copy of ours can be reset');
    const shown = applyPending(WITH_BROKEN, [
      { op: 'reset', ref: { kind: 'section', name: 'needs-you' } },
    ]);
    assert.equal(shown.broken.length, 3);
  });
});
