// Settings → Blocks against the fake source: listing ours and yours, Reset on an edited default, skipped files with
// their reason, history and Undo, and a refusal putting the change back with Retry.
// Run: npx tsx --test 'src/renderer/screens/settings/blocks/*.test.tsx' (from apps/desktop)
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BlocksPage, type BlocksPageActions, type ThemePick } from './BlocksPage';
import { createBlocksController, type BlocksController } from './controller';
import { createFakeBlocksSource, type FakeBlocksSource } from './fake';
import {
  applyPending,
  canReset,
  diffLines,
  filePath,
  sameRef,
  themeChoice,
  themeInUse,
} from './model';
import { COMPARISONS, DEFAULTS, HISTORY, SNAPSHOT, WITH_BROKEN } from './preview/fixtures';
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
  const source = createFakeBlocksSource({
    snapshot,
    history,
    defaults: DEFAULTS,
    comparisons: COMPARISONS,
  });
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
  openCompare: () => {},
  closeCompare: () => {},
  keepMine: () => {},
  useNew: () => {},
};

const html = (controller: BlocksController): string =>
  renderToStaticMarkup(<BlocksPage state={controller.getState()} actions={NOOP} />);

const PEOPLE: BlockRef = { kind: 'section', name: 'people' };
const SHOP: BlockRef = { kind: 'rule', name: 'shop-archive' };
const STANDARD: BlockRef = { kind: 'keys', name: 'standard' };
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

  test('Settings draws the loader’s snapshot at once, before the read answers', () => {
    const { controller } = setup();
    assert.match(html(controller), />People</);
  });

  test('an updated original offers Compare, which shows both files and Keep mine / Use the new one', async () => {
    const { source, controller } = setup();
    await controller.load();
    const page = html(controller);
    assert.match(page, /Aplos updated the original\. Compare to see what changed\./);
    assert.match(page, /aria-label="Compare standard"/);
    await controller.openCompare(STANDARD);
    const dialog = html(controller);
    assert.match(dialog, />Keep mine</);
    assert.match(dialog, />Use the new one</);
    assert.match(
      dialog,
      /data-side="ours"[^>]*><span class="settings-diff__mark">\+<\/span> {4}&quot;mail\.pin&quot;/,
    );
    assert.match(
      dialog,
      /data-side="mine"[^>]*><span class="settings-diff__mark">−<\/span> {4}&quot;mail\.done&quot;/,
    );
    assert.ok(source.calls.includes('compare keys:standard'));
  });

  test('Keep mine keeps your copy and the notice goes; a refusal puts it back with the reason', async () => {
    const { source, controller, undos } = setup();
    await controller.load();
    source.refuseNext('The data folder is read-only. Check its permissions, then try again.');
    await controller.keepMine(STANDARD);
    assert.equal(controller.getState().compare, null);
    assert.match(html(controller), /data folder is read-only/);
    assert.match(html(controller), /aria-label="Compare standard"/);
    await controller.keepMine(STANDARD);
    const kept = source.current().blocks.find(b => sameRef(b, STANDARD));
    assert.equal(kept?.origin, 'edited');
    assert.equal(kept?.originalUpdated, false);
    assert.doesNotMatch(html(controller), /Aplos updated the original/);
    assert.equal(undos.length, 0, 'nothing changed on disk, so there is nothing to undo');
  });

  test('Use the new one takes our original, with Undo putting your copy back', async () => {
    const { source, controller, undos } = setup();
    await controller.load();
    await controller.openCompare(STANDARD);
    await controller.useNew(STANDARD);
    assert.equal(controller.getState().compare, null);
    assert.equal(source.current().blocks.find(b => sameRef(b, STANDARD))?.origin, 'ours');
    assert.equal(undos[0]?.message, 'standard is back to the default');
    undos[0]!.undo();
    await flush();
    assert.equal(source.current().blocks.find(b => sameRef(b, STANDARD))?.origin, 'edited');
  });

  test('a compare that cannot be read says so and offers Retry', async () => {
    const { source, controller } = setup();
    await controller.load();
    source.failNextRead();
    await controller.openCompare(STANDARD);
    assert.equal(
      controller.getState().compare?.error,
      'Couldn’t read the two files to compare. Nothing changed.',
    );
    assert.match(html(controller), />Try again</);
  });

  test('diffLines: shared lines once, then each side in file order', () => {
    assert.deepEqual(diffLines('a\nb\nc', 'a\nc\nd'), [
      { side: 'both', text: 'a' },
      { side: 'mine', text: 'b' },
      { side: 'both', text: 'c' },
      { side: 'ours', text: 'd' },
    ]);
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
  describe('Themes: the pick in appearance.theme', () => {
    const picked: (string | null)[] = [];
    const pick = (chosen: string | null): ThemePick => ({
      chosen,
      use: name => picked.push(themeChoice(name)),
    });
    const themeRow = (page: string, name: string, broken = false): string => {
      const id = `set-blocks-${broken ? 'skipped-' : ''}theme-${name}`;
      const start = page.indexOf(`id="${id}"`);
      assert.ok(start > 0, `${id} is drawn`);
      const ids = [...page.matchAll(/id="(set-blocks-[^"]*)"/g)];
      const next = ids.find(m => (m.index ?? 0) > start && !(m[1] ?? '').startsWith(id));
      return page.slice(start, next?.index);
    };
    const page = (snapshot: BlocksSnapshot, chosen: string | null) => {
      const { controller } = setup(snapshot);
      return controller
        .load()
        .then(() =>
          renderToStaticMarkup(
            <BlocksPage state={controller.getState()} actions={NOOP} theme={pick(chosen)} />,
          ),
        );
    };

    test('no pick: Paper is in use and every other theme offers Use this theme', async () => {
      const shown = await page(SNAPSHOT, null);
      assert.match(themeRow(shown, 'paper'), /In use/);
      assert.doesNotMatch(themeRow(shown, 'paper'), /Use this theme/);
      assert.match(themeRow(shown, 'harbor'), /Use this theme/);
    });

    test('picking and switching: the picked theme is in use and Paper offers to come back', async () => {
      const shown = await page(SNAPSHOT, 'harbor');
      assert.match(themeRow(shown, 'harbor'), /In use/);
      assert.match(themeRow(shown, 'paper'), /Use this theme/);
      assert.equal(themeInUse(SNAPSHOT, 'harbor'), 'harbor');
      pick('harbor').use('paper');
      pick(null).use('harbor');
      assert.deepEqual(picked.splice(0), [null, 'harbor'], 'Paper is written as no pick');
    });

    test('the Themes group takes the focus a pressed Use this theme drops (DESIGN 11.2)', async () => {
      const shown = await page(SNAPSHOT, null);
      assert.match(
        shown,
        /class="settings-anchor"[^>]*data-setting-anchor="themes"[^>]*tabindex="-1"/,
      );
    });

    test('a deleted picked theme is Paper', async () => {
      const gone = { ...SNAPSHOT, blocks: SNAPSHOT.blocks.filter(b => b.name !== 'harbor') };
      assert.equal(themeInUse(gone, 'harbor'), 'paper');
      assert.match(themeRow(await page(gone, 'harbor'), 'paper'), /In use/);
    });

    test('a broken picked theme is Paper, and its skipped row shows the reason and Using Paper', async () => {
      const shown = await page(WITH_BROKEN, 'neon');
      assert.match(themeRow(shown, 'paper'), /In use/);
      const neon = themeRow(shown, 'neon', true);
      assert.match(neon, /too faint to read at night/);
      assert.match(neon, /Using Paper/);
    });
  });
});
