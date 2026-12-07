// The focus letter in the layout, and new mail waiting under hold (DESIGN.md §5 rule 6, §7.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PanelRecord, PanelTheme } from '@aplos/contract/panels/protocol';
import {
  createHomePanel,
  HOLD_CAP_MS,
  HOLD_MS,
  type HomeViewState,
} from '../../../src/renderer/screens/home/panel/homePanel';
import {
  buildLayout,
  itemAt,
  itemTop,
  layoutTotal,
  letterSpot,
  type HomeMetrics,
} from '../../../src/renderer/screens/home/panel/homeLayout';
import { homeRows } from '../../../src/renderer/screens/home/panel/homeStore';
import { sampleHome } from './homeFixtures';
import { linkFakeHost } from './fakeLink';

const theme: PanelTheme = {
  scheme: 'light',
  colors: Object.fromEntries(
    PAPER_COLOR_TOKENS.map(token => [token, 'currentcolor']),
  ) as PanelTheme['colors'],
};
const metrics: HomeMetrics = {
  row: 40,
  header: 32,
  briefShort: 32,
  fact: 20,
  briefEnd: 12,
  notice: 40,
  letter: 192,
  letterFit: 160,
};

function key(k: string) {
  return { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
}

function start(records: readonly PanelRecord[] = sampleHome()) {
  const link = linkFakeHost({ records, theme });
  const renders: HomeViewState[] = [];
  const timers: { run: () => void; at: number }[] = [];
  const clock = { now: 1_000 };
  const panel = createHomePanel(
    link.port,
    { render: state => void renders.push(state), applyTheme: () => {} },
    {
      setTimer: (run, ms) => void timers.push({ run, at: clock.now + ms }),
      now: () => clock.now,
    },
  );
  link.flush();
  /** Moves the clock on and runs every timer that is due by then. */
  function wait(ms: number): void {
    clock.now += ms;
    for (const timer of timers.splice(0).sort((a, b) => a.at - b.at)) {
      if (timer.at <= clock.now) timer.run();
      else timers.push(timer);
    }
  }
  const press = (k: string) => panel.key(key(k));
  const ids = () => homeRows(panel.store).map(row => row.record.conversationId);
  const last = () => renders.at(-1)!;
  return { link, panel, press, ids, last, wait };
}

function arrival(id: string): PanelRecord {
  const base = sampleHome()[0];
  return { ...base, conversationId: id, headers: { ...base.headers, date: Date.UTC(2027, 0, 1) } };
}

test('the cursor row is the focus letter: rows below move down by the card, rows above stay', () => {
  const { panel, press } = start();
  const layout = buildLayout(panel.store, metrics);
  const first = letterSpot(layout, panel.store, metrics)!;
  assert.equal(layout.items[first.item].key, 'c0');
  assert.equal(first.extra, metrics.letter - metrics.row);
  assert.equal(
    itemTop(layout, first.item + 1, first),
    layout.offsets[first.item + 1] + first.extra,
  );
  assert.equal(layoutTotal(layout, first), layout.total + first.extra);
  assert.equal(
    itemAt(layout, layout.offsets[first.item] + 150, first),
    first.item,
    'inside the card',
  );
  press('j');
  const next = letterSpot(layout, panel.store, metrics)!;
  assert.equal(layout.items[next.item].key, 'c1');
  assert.equal(itemTop(layout, first.item, next), layout.offsets[first.item], 'c0 is a row again');
  assert.equal(
    next.extra,
    metrics.letter + 2 * metrics.fact - layout.offsets[next.item + 1] + layout.offsets[next.item],
    'a brief card keeps its facts',
  );
});

test('while rows are picked there is no letter, and no summary means the card fits the subject', () => {
  const { panel, press } = start(sampleHome().map(record => ({ ...record, short: undefined })));
  const layout = buildLayout(panel.store, metrics);
  assert.equal(letterSpot(layout, panel.store, metrics)!.extra, metrics.letterFit - metrics.row);
  press('x');
  assert.equal(letterSpot(layout, panel.store, metrics), null);
});

test('new mail waits while you are working and lands once hold lets go, cursor unmoved', () => {
  const { link, panel, press, ids, last, wait } = start();
  press('j');
  wait(100);
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c99') }] });
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c98') }] });
  link.flush();
  assert.ok(!ids().includes('c99'), 'not yet');
  const header = buildLayout(last().store, metrics).items[0];
  assert.equal(header.kind === 'header' && header.waiting, 2, '"2 new" beside the first label');
  wait(HOLD_MS);
  assert.deepEqual(ids().slice(0, 2).sort(), ['c98', 'c99']);
  assert.equal(panel.store.focusId, 'c1');
  assert.equal(panel.store.held.size, 0);
});

test('waiting mail lands by the cap even when keys keep coming', () => {
  const { link, press, ids, wait } = start();
  press('j');
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c99') }] });
  link.flush();
  for (let t = 0; t < HOLD_CAP_MS; t += 200) {
    press('j');
    wait(200);
  }
  assert.ok(ids().includes('c99'));
});

test('with the pointer over the list mail waits; leaving lets it land after hold', () => {
  const { link, panel, ids, wait } = start();
  panel.hover(true);
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c99') }] });
  link.flush();
  wait(HOLD_CAP_MS * 2);
  assert.ok(!ids().includes('c99'));
  panel.hover(false);
  wait(HOLD_MS - 1);
  assert.ok(!ids().includes('c99'));
  wait(1);
  assert.ok(ids().includes('c99'));
});

test('idle Home takes new mail at once, and your own Undo never waits', () => {
  const { link, panel, press, ids, wait } = start();
  wait(HOLD_MS);
  link.host.records.set('c99', arrival('c99'));
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c99') }] });
  link.flush();
  assert.equal(ids()[0], 'c99');
  panel.act('mail.done', 'c99');
  link.flush();
  assert.ok(!ids().includes('c99'));
  press('z');
  link.flush();
  assert.equal(ids()[0], 'c99', 'Undo puts it straight back');
});

test('a waiting conversation that is removed never lands', () => {
  const { link, ids, press, wait, panel } = start();
  press('j');
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c99') }] });
  link.host.send({
    v: 1,
    type: 'changed',
    changes: [{ change: 'removed', conversationId: 'c99', section: 'needsYou' }],
  });
  link.flush();
  assert.equal(panel.store.held.size, 0);
  wait(HOLD_MS);
  assert.ok(!ids().includes('c99'));
});

test('waiting mail lands at once when you clear the last conversation', () => {
  const { link, panel, ids } = start(sampleHome().slice(0, 1));
  panel.hover(true);
  link.host.send({ v: 1, type: 'changed', changes: [{ change: 'added', record: arrival('c99') }] });
  link.flush();
  assert.ok(!ids().includes('c99'), 'waits under the pointer');
  panel.act('mail.done', 'c0');
  link.flush();
  assert.deepEqual(ids(), ['c99'], 'an empty Home never hides waiting mail');
});

test('the letter buttons run Later and Done on their conversation', () => {
  const { link, panel, ids } = start();
  panel.act('mail.later', 'c1');
  link.flush();
  assert.ok(!ids().includes('c1'));
  const later = link.host.received.find(m => m.type === 'propose');
  assert.deepEqual(later?.type === 'propose' && later.action, {
    op: 'later',
    conversationId: 'c1',
  });
});
