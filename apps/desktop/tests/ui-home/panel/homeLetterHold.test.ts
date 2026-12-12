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
import { suggestedActionFor } from '../../../src/renderer/screens/home/panel/homeSections';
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

test('subsequent section headers carry sectionGap separation while the first header sits flush', () => {
  const { panel } = start();
  const layout = buildLayout(panel.store, { ...metrics, sectionGap: 32 });
  const headers = layout.items
    .map((item, i) => ({ item, height: layout.offsets[i + 1] - layout.offsets[i] }))
    .filter(entry => entry.item.kind === 'header');
  assert.equal(headers.length, 4);
  assert.equal(headers[0].item.kind === 'header' && headers[0].item.first, true);
  assert.equal(headers[0].height, metrics.header);
  for (const next of headers.slice(1)) {
    assert.equal(next.item.kind === 'header' && next.item.first, false);
    assert.equal(next.height, metrics.header + 32);
  }
});

test('the focus letter exposes suggested, Later and Done hints and runs mail.suggested per lane', () => {
  const { link, panel, ids, last } = start();
  assert.deepEqual(last().hints.suggested, ['Space']);
  assert.ok(last().hints.later.includes('l'));
  assert.ok(last().hints.done.includes('e'));
  assert.equal(suggestedActionFor({ section: 'needsYou', job: 'ask' }).label, 'Reply');
  assert.equal(suggestedActionFor({ section: 'updates', job: 'update' }).isDone, true);
  assert.equal(
    suggestedActionFor({ section: 'waitingOn', job: 'ask' }).label,
    'Reply with a nudge',
  );
  // Needs you: main action forwards Space to core (opens Reply).
  panel.act('mail.suggested', 'c0');
  link.flush();
  assert.deepEqual(link.host.received.at(-1), {
    v: 1,
    type: 'key',
    chord: 'Space',
    conversationId: 'c0',
  });
  // Updates: main action is Done, handled optimistically inside the panel.
  panel.act('mail.suggested', 'c2');
  assert.ok(!ids().includes('c2'), 'Done on Updates commits optimistically');
  link.flush();
  const done = link.host.received.find(
    m => m.type === 'propose' && m.action.op === 'done' && m.action.conversationId === 'c2',
  );
  assert.ok(done, 'proposes Done for c2');
});

test('external shell commands move focus with list.down / list.up and run mail.suggested', () => {
  const { link, panel, ids } = start();
  assert.equal(panel.store.focusId, 'c0');
  link.host.send({ v: 1, type: 'command', command: 'list.down' });
  link.flush();
  assert.equal(panel.store.focusId, 'c1');
  link.host.send({ v: 1, type: 'command', command: 'list.up' });
  link.flush();
  assert.equal(panel.store.focusId, 'c0');
  link.host.send({ v: 1, type: 'command', command: 'list.down' });
  link.host.send({ v: 1, type: 'command', command: 'list.down' });
  link.host.send({ v: 1, type: 'command', command: 'mail.suggested' });
  link.flush();
  assert.ok(!ids().includes('c2'), 'Space via shell command marks Updates row done');
});

test('clicking the focus letter primary button never hijacks into retryByKey on a readError', () => {
  const { link, panel } = start();
  // Inject a section readError on waitingOn while focusing healthy c0 in needsYou.
  panel.store.readErrors.set('waitingOn', 'Offline.');
  const beforeReads = link.host.received.filter(m => m.type === 'readSection').length;
  panel.act('mail.suggested', 'c0');
  link.flush();
  assert.equal(
    link.host.received.filter(m => m.type === 'readSection').length,
    beforeReads,
    'clicking Reply does not retry waitingOn',
  );
  assert.deepEqual(link.host.received.at(-1), {
    v: 1,
    type: 'key',
    chord: 'Space',
    conversationId: 'c0',
  });
});

test('Space on Updates marks only the focused row done, even when multiple rows are selected', () => {
  const { link, press, ids } = start();
  // Select c0, move down to c2 (Updates), press Space.
  press('x');
  press('j');
  press('j');
  press(' ');
  link.flush();
  assert.ok(!ids().includes('c2'), 'focused Updates row marked done');
  assert.ok(ids().includes('c0'), 'bulk-selected c0 is untouched by Space');
});

test('remapped suggested and reply chords are honored by hints, Space handling, and shell commands', () => {
  const { link, press, last, ids } = start();
  link.host.send({
    v: 1,
    type: 'keys',
    keys: {
      bindings: [
        { context: 'list', chord: 'j', command: 'list.down' },
        { context: 'list', chord: 'l', command: 'mail.later' },
        { context: 'list', chord: 'y', command: 'mail.later' },
        { context: 'home', chord: 'ArrowLeft', command: 'mail.later' },
        { context: 'list', chord: 'e', command: 'mail.done' },
        { context: 'home', chord: 'ArrowRight', command: 'mail.done' },
        { context: 'list', chord: 'g', command: 'mail.suggested' },
        { context: 'list', chord: 'w', command: 'mail.reply' },
      ],
    },
  });
  link.flush();
  assert.deepEqual(last().hints.suggested, ['g']);
  assert.deepEqual(last().hints.later, ['ArrowLeft', 'l', 'y']);
  assert.deepEqual(last().hints.done, ['ArrowRight', 'e']);
  // Move to Updates (c2): unmapped Space forwards to core, while remapped 'g' marks c2 done locally.
  press('j');
  press('j');
  press(' ');
  link.flush();
  assert.ok(ids().includes('c2'), 'unmapped Space no longer runs local Done');
  assert.equal(link.host.received.at(-1)?.type, 'key');
  press('g');
  link.flush();
  assert.ok(!ids().includes('c2'), 'remapped g runs Updates Done locally');
  // Shell-forwarded mail.reply uses remapped chord 'w'.
  link.host.send({ v: 1, type: 'command', command: 'mail.reply' });
  link.flush();
  const lastMsg = link.host.received.at(-1);
  assert.equal(lastMsg?.type === 'key' && lastMsg.chord, 'w');
});

test('empty Home shell commands never bounce keys back to the core', () => {
  const { link } = start([]);
  const before = link.host.received.length;
  link.host.send({ v: 1, type: 'command', command: 'mail.reply' });
  link.host.send({ v: 1, type: 'command', command: 'mail.suggested' });
  link.flush();
  assert.equal(link.host.received.length, before);
});

test('Updates row with verified link/calendar action forwards Space to core instead of running local Done', () => {
  const seed: PanelRecord[] = sampleHome().map(record =>
    record.conversationId === 'c2'
      ? {
          ...record,
          action: { kind: 'link', label: 'Open invite', url: 'https://invite.example/go' },
        }
      : record,
  );
  const { link, panel, press, ids } = start(seed);
  press('j');
  press('j');
  assert.equal(panel.store.focusId, 'c2');
  press(' ');
  link.flush();
  assert.ok(ids().includes('c2'), 'link action on Updates does not locally mark the row Done');
  const forwarded = link.host.received.at(-1);
  assert.equal(forwarded?.type, 'key');
  assert.equal(forwarded?.type === 'key' && forwarded.chord, 'Space');
  assert.equal(forwarded?.type === 'key' && forwarded.conversationId, 'c2');
});
