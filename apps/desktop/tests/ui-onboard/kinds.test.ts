// The kinds review during the first sync (S6b: RETHINK Part 2, owner 2026-11-29). Kinds come from the first look's fake
// panel host and choices go to a fake block writer until the real host and the engine's block tool are wired.
// Run: cd apps/desktop && npx tsx --test tests/ui-onboard/kinds.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PanelToCore } from '@aplos/contract/panels/protocol';
import { createFakeHost } from '../../src/renderer/onboarding/firstLook/fakeHost';
import { firstSyncCommands } from '../../src/renderer/onboarding/firstSync/model';
import {
  blockName,
  homeWithPromos,
  promosWrites,
  treatmentWrite,
} from '../../src/renderer/onboarding/kinds/blocks';
import { createFakeBlockWriter } from '../../src/renderer/onboarding/kinds/fakeBlocks';
import { fakeKindRecords } from '../../src/renderer/onboarding/kinds/fakeKinds';
import { KindsReview } from '../../src/renderer/onboarding/kinds/KindsReview';
import {
  buildKinds,
  choiceLine,
  currentKind,
  hasMore,
  KIND_SECTIONS,
  KINDS_COPY,
  KINDS_PER_ROUND,
  loadKinds,
  pickOf,
  reviewFocus,
  reviewMain,
  reviewReduce,
  startReview,
  type ReviewState,
} from '../../src/renderer/onboarding/kinds/kinds.model';
import { stepStates } from '../../src/renderer/onboarding/steps/states';

const NOW = Date.UTC(2026, 10, 30, 17, 0);
const noop = () => {};
const filled = (html: string): number => (html.match(/data-variant="filled"/g) ?? []).length;
const kinds = () => buildKinds(fakeKindRecords(NOW), NOW);

function keepTimes(state: ReviewState, n: number): ReviewState {
  let next = state;
  for (let i = 0; i < n; i += 1) next = reviewReduce(next, { type: 'keep' });
  return next;
}

function render(state: ReviewState, failed = false): string {
  return renderToStaticMarkup(
    createElement(KindsReview, {
      state,
      failed,
      onKeep: noop,
      onChange: noop,
      onMore: noop,
      onPromos: noop,
      onRetry: noop,
    }),
  );
}

describe('kinds review: the highest-volume kinds from the newest two weeks', () => {
  test('orders kinds by volume, leaves out promos and mail older than two weeks', () => {
    const list = kinds();
    assert.deepEqual(
      list.map(k => k.label),
      ['Shipping', 'App alerts', 'Bills', 'Receipts', 'Sign in codes', 'Newsletters'],
    );
    assert.deepEqual(
      list.map(k => k.count),
      [9, 7, 5, 4, 3, 2],
    );
    assert.ok(list.every(k => !('kind' in k.match) || k.match.kind !== 'promo'));
    assert.ok(list.every(k => k.label !== 'Old kind'));
  });

  test('each kind has a real example and our default already picked', () => {
    const [shipping, alerts] = kinds();
    assert.equal(choiceLine(shipping!, shipping!.shape), 'Shipping, as a brief');
    assert.equal(choiceLine(alerts!, alerts!.shape), 'App alerts, as one line');
    assert.equal(shipping!.example.sender, 'Parcel Post');
    assert.match(shipping!.example.why, /shipping notice/);
  });

  test('a kind with no facts to copy never offers a brief', () => {
    const alerts = kinds()[1]!;
    assert.deepEqual(alerts.shapes, ['line', 'full', 'hidden']);
  });

  test('mail you decided yourself is left out', () => {
    const records = fakeKindRecords(NOW).map(r =>
      r.kind === 'shipping' ? { ...r, decidedBy: 'you' as const } : r,
    );
    assert.ok(buildKinds(records, NOW).every(k => k.label !== 'Shipping'));
  });

  test('reads every machine-mail section through readSection messages that pass the contract', async () => {
    const host = createFakeHost({ records: fakeKindRecords(NOW) });
    const list = await loadKinds(host, NOW);
    assert.equal(list?.length, 6);
    assert.deepEqual(
      host.requests.map(m => (m.type === 'readSection' ? m.section : m.type)),
      [...KIND_SECTIONS],
    );
    for (const message of host.requests) assert.ok(PanelToCore.safeParse(message).success);
  });

  test('a refused read means no review, never a raw reason', async () => {
    assert.equal(await loadKinds(createFakeHost({ refuse: true }), NOW), null);
  });
});

describe('kinds review: keys and the promos question', () => {
  test('Keep goes to the next kind; Change cycles the pick in place', () => {
    const start = startReview(kinds());
    const changed = reviewReduce(start, { type: 'change' });
    const shipping = currentKind(changed)!;
    assert.equal(pickOf(changed, shipping), 'full');
    assert.equal(changed.at, 0);
    const kept = reviewReduce(changed, { type: 'keep' });
    assert.equal(currentKind(kept)?.label, 'App alerts');
  });

  test('five kinds, then the promos question, and More keeps going', () => {
    const promos = keepTimes(startReview(kinds()), KINDS_PER_ROUND);
    assert.equal(promos.phase, 'promos');
    assert.equal(hasMore(promos), true);
    assert.equal(reviewMain(promos), 'hidePromos');
    const more = reviewReduce(promos, { type: 'more' });
    assert.equal(currentKind(more)?.label, 'Newsletters');
    const done = reviewReduce(more, { type: 'keep' });
    assert.equal(done.phase, 'promos');
    assert.equal(hasMore(done), false);
  });

  test('with no kinds, the review is the promos question alone', () => {
    assert.equal(startReview([]).phase, 'promos');
  });

  test('Return in the review is the review, not Open Aplos', () => {
    const calls: string[] = [];
    let reviewing = true;
    const handlers = firstSyncCommands({
      view: () => {
        throw new Error('the view is not read while reviewing');
      },
      drillOpen: () => false,
      notice: () => undefined,
      onOpen: () => calls.push('open'),
      onDrill: noop,
      onLeaveDrill: noop,
      reviewOpen: () => reviewing,
      onReviewMain: () => calls.push('review'),
    });
    const ctx = {} as never;
    assert.equal(handlers['onboarding.continue']!.when!(ctx), true);
    handlers['onboarding.continue']!.run(ctx);
    handlers['onboarding.openAplos']!.run(ctx);
    assert.deepEqual(calls, ['review', 'open']);
    reviewing = false;
  });

  test('C in the review changes the kind on screen, and only there', () => {
    const calls: string[] = [];
    let onKind = true;
    let drill = false;
    const handlers = firstSyncCommands({
      view: () => {
        throw new Error('the view is not read for C');
      },
      drillOpen: () => drill,
      notice: () => undefined,
      onOpen: noop,
      onDrill: noop,
      onLeaveDrill: noop,
      reviewOpen: () => true,
      reviewCanChange: () => onKind,
      onReviewChange: () => calls.push('change'),
    });
    const ctx = {} as never;
    const change = handlers['onboarding.change']!;
    assert.equal(change.when!(ctx), true);
    change.run(ctx);
    assert.deepEqual(calls, ['change']);
    onKind = false;
    assert.equal(change.when!(ctx), false);
    onKind = true;
    drill = true;
    assert.equal(change.when!(ctx), false);
  });

  test('focus lands on the filled button for each kind and for the question', () => {
    const start = startReview(kinds());
    assert.deepEqual(reviewFocus(start).focus, { kind: 'button', label: KINDS_COPY.keep });
    const promos = keepTimes(start, KINDS_PER_ROUND);
    assert.deepEqual(reviewFocus(promos).focus, { kind: 'button', label: KINDS_COPY.promosHide });
    assert.notEqual(reviewFocus(start).focusKey, reviewFocus(keepTimes(start, 1)).focusKey);
  });
});

describe('kinds review: each choice is a settings block', () => {
  test('a kept brief writes a treatment with its facts', () => {
    const shipping = kinds()[0]!;
    assert.deepEqual(treatmentWrite(shipping.match, 'brief', shipping.facts), {
      kind: 'treatment',
      name: 'shipping',
      block: {
        match: { kind: 'shipping' },
        shape: 'brief',
        facts: ['arrival date', 'carrier', 'tracking number'],
      },
    });
  });

  test('mail with no kind is matched by its job, under our default file for that job', () => {
    const newsletters = kinds()[5]!;
    assert.deepEqual(treatmentWrite(newsletters.match, 'full', []), {
      kind: 'treatment',
      name: 'newsletters',
      block: { match: { job: 'read' }, shape: 'full' },
    });
  });

  test('promos: hidden is a not-shown treatment; show is a Promos section of lines before Everything else', () => {
    const match = { kind: 'promo' };
    assert.deepEqual(promosWrites(false, ['needsYou', 'everythingElse']), [
      { kind: 'treatment', name: 'promos', block: { match, shape: 'hidden' } },
    ]);
    assert.deepEqual(promosWrites(true, ['needsYou', 'everythingElse', 'records']), [
      { kind: 'section', name: 'promos', block: { title: 'Promos', match } },
      { kind: 'treatment', name: 'promos', block: { match, shape: 'line' } },
      {
        kind: 'home',
        name: 'home',
        block: { sections: ['needsYou', 'promos', 'everythingElse', 'records'] },
      },
    ]);
    assert.equal(promosWrites(true, []).length, 2, 'without an order, the order is left alone');
  });

  test('Home with Promos: before Everything else, once, or last', () => {
    assert.deepEqual(homeWithPromos(['a', 'promos', 'everythingElse']), [
      'a',
      'promos',
      'everythingElse',
    ]);
    assert.deepEqual(homeWithPromos(['a', 'b']), ['a', 'b', 'promos']);
  });

  test("a kind named like one of our job files gets its own file, never the job's", () => {
    assert.equal(treatmentWrite({ kind: 'newsletters' }, 'line', []).name, 'newslettersKind');
    assert.equal(treatmentWrite({ job: 'read' }, 'line', []).name, 'newsletters');
    assert.equal(treatmentWrite({ kind: 'shipping' }, 'line', []).name, 'shipping');
  });

  test("block names fit the block tool, in our defaults' style", () => {
    assert.equal(blockName('sign-in codes'), 'signInCodes');
    assert.equal(blockName('Sign-in codes!'), 'signInCodes');
    assert.equal(blockName('!!'), 'mail');
    assert.match(blockName('x'.repeat(100)), /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
  });

  test('the fake writer keeps each write and can refuse', async () => {
    const writer = createFakeBlockWriter();
    assert.deepEqual(await writer.write(promosWrites(false, [])[0]!), { ok: true });
    assert.equal(writer.writes.length, 1);
    const refusing = createFakeBlockWriter({ refuse: true });
    assert.equal((await refusing.write(promosWrites(true, [])[0]!)).ok, false);
  });
});

describe('kinds review: the screen', () => {
  test('one filled button, the pick in plain words, Esc opens Aplos', () => {
    const html = render(startReview(kinds()));
    assert.equal(filled(html), 1);
    assert.match(html, /Shipping, as a brief/);
    assert.match(html, /1 of 5/);
    assert.match(html, />Change</);
    assert.match(html, /opens Aplos/);
  });

  test('the promos question offers More kinds while more are left', () => {
    const html = render(keepTimes(startReview(kinds()), KINDS_PER_ROUND));
    assert.equal(filled(html), 1);
    assert.match(html, /Show promos\?/);
    assert.match(html, /More kinds/);
    assert.match(html, /Keep them hidden/);
  });

  test('a refused save shows one plain line with Try again', () => {
    const html = render(startReview(kinds()), true);
    assert.match(html, /Could not save that choice/);
    assert.doesNotMatch(html, /refused by the fake writer/);
  });

  test('every kinds preview state renders with no banned glyph or exclamation mark', () => {
    const names = Object.keys(stepStates).filter(n => n.startsWith('kinds-'));
    assert.equal(names.length, 6);
    for (const name of names) {
      const html = renderToStaticMarkup(createElement(() => stepStates[name]!.render()));
      assert.doesNotMatch(html, /!|✨|⭐|sparkle|wand/i, name);
      assert.ok(html.includes('.example') === false, `${name} shows no address`);
    }
  });
});
