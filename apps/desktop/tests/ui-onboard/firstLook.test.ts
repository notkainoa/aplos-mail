// The first look at Home and the keys step (S6: RETHINK Part 5). Records come from a small fake panel host until the
// real one lands on next. Run: cd apps/desktop && npx tsx --test tests/ui-onboard/firstLook.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PanelToCore } from '@aplos/contract/panels/protocol';
import { createAppRegistry } from '../../src/renderer/commands';
import { createFakeHost, fakeRecords } from '../../src/renderer/onboarding/firstLook/fakeHost';
import { FirstLookStep } from '../../src/renderer/onboarding/firstLook/FirstLook';
import {
  buildGroups,
  FIRST_LOOK_COPY,
  FIRST_LOOK_LIMIT,
  hostPorts,
  loadFirstLook,
  NO_HOST_PORTS,
} from '../../src/renderer/onboarding/firstLook/firstLook.model';
import { DRILL_START, drillPreset } from '../../src/renderer/onboarding/firstSync/drill.model';
import { keysCommands, KeysStep } from '../../src/renderer/onboarding/steps/Keys';
import { stepStates } from '../../src/renderer/onboarding/steps/states';
import { AI_LABELS } from '../../src/renderer/onboarding/steps/ai.model';

const NOW = Date.UTC(2026, 10, 30, 17, 0);
const noop = () => {};
const chrome = { dashes: { step: 4, of: 5 }, connected: true, onBack: noop };
const filled = (html: string): number => (html.match(/data-variant="filled"/g) ?? []).length;

describe('first look: Home sorted with plain facts', () => {
  test('reads each Home section through readSection messages that pass the panel contract', async () => {
    const host = createFakeHost({ records: fakeRecords(NOW) });
    const state = await loadFirstLook(hostPorts(host));
    assert.equal(state.phase, 'ready');
    assert.deepEqual(
      host.requests.map(r => (r.type === 'readSection' ? r.section : r.type)),
      ['needsYou', 'updates', 'newPeople', 'waitingOn'],
    );
    for (const message of host.requests) {
      assert.equal(PanelToCore.safeParse(message).success, true, 'a valid PanelToCore message');
    }
  });

  test('groups follow Home order, show the why sentence, and leave out sections not on Home', async () => {
    const state = await loadFirstLook(hostPorts(createFakeHost({ records: fakeRecords(NOW) })));
    assert.equal(state.phase, 'ready');
    if (state.phase !== 'ready') return;
    assert.deepEqual(
      state.groups.map(g => g.label),
      ['Needs you', 'Updates', 'New people', 'Waiting on'],
    );
    const first = state.groups[0]?.rows[0];
    assert.equal(first?.sender, 'Priya Shah');
    assert.match(first?.why ?? '', /A question from someone you write to/);
    const all = state.groups.flatMap(g => g.rows.map(r => r.subject));
    assert.ok(!all.includes('Ten plants for shade'), 'newsletters are not in the first look');
  });

  test('every invented record was decided by the plain facts, with made-up addresses only', () => {
    for (const record of fakeRecords(NOW)) {
      assert.equal(record.decidedBy, 'facts', 'no AI key needed');
      assert.equal(record.confidence, undefined);
      assert.match(record.headers.from.address ?? '', /\.(example|test)$/);
    }
  });

  test('hidden records and empty sections are left out; each section is capped', () => {
    const records = fakeRecords(NOW);
    const many = Array.from({ length: 6 }, (_, i) => ({
      ...records[0]!,
      conversationId: `n${i}`,
    }));
    const hidden = { ...records[2]!, treatment: 'hidden' as const };
    const groups = buildGroups({ needsYou: many, updates: [hidden] });
    assert.deepEqual(
      groups.map(g => [g.id, g.rows.length]),
      [['needsYou', FIRST_LOOK_LIMIT]],
    );
  });

  test('a refused read is one plain failure with Try again, never the core reason', async () => {
    const state = await loadFirstLook(hostPorts(createFakeHost({ refuse: true })));
    assert.deepEqual(state, { phase: 'failed' });
    const html = renderToStaticMarkup(
      createElement(FirstLookStep, { chrome, state, onContinue: noop, onRetry: noop }),
    );
    assert.match(html, /Nothing changed in your mail/);
    assert.match(html, /Try again/);
    assert.doesNotMatch(html, /Not allowed/);
  });

  test('with no panel host the step shows the empty line and still goes on', async () => {
    const state = await loadFirstLook(NO_HOST_PORTS);
    assert.deepEqual(state, { phase: 'ready', groups: [] });
    const html = renderToStaticMarkup(
      createElement(FirstLookStep, { chrome, state, onContinue: noop, onRetry: noop }),
    );
    assert.match(html, new RegExp(FIRST_LOOK_COPY.empty));
    assert.match(html, />Continue</);
    assert.equal(filled(html), 1);
  });

  test('copy: plain words, no exclamation marks, no AI ornament', () => {
    for (const name of Object.keys(stepStates).filter(k => /^(first-look|keys)-/.test(k))) {
      const html = renderToStaticMarkup(createElement(() => stepStates[name]!.render()));
      assert.doesNotMatch(html, /!/, `${name} has an exclamation mark`);
      assert.doesNotMatch(html, /sparkle|wand|star|magic/i, `${name} has an AI ornament`);
      assert.ok(filled(html) <= 1, `${name} has more than one filled button`);
    }
  });
});

describe('the AI key step works without a key', () => {
  test('the skip says Aplos still sorts', () => {
    assert.equal(AI_LABELS.skip, 'Skip, sort without AI');
  });
});

describe('keys primer', () => {
  test('drill keys drive the practice letters; Return finishes setup', () => {
    const keys: string[] = [];
    let finished = 0;
    const handlers = keysCommands(
      k => keys.push(k),
      () => (finished += 1),
    );
    for (const id of ['drill.next', 'drill.suggested', 'drill.done', 'drill.ask', 'drill.undo']) {
      void handlers[id]?.run({} as never);
    }
    void handlers['drill.leave']?.run({} as never);
    assert.deepEqual(keys, ['next', 'suggested', 'done', 'ask', 'undo']);
    assert.equal(finished, 1);
  });

  test('every drill command it handles is in the catalog under the drill context', () => {
    const registry = createAppRegistry();
    for (const id of Object.keys(keysCommands(noop, noop))) {
      assert.ok(registry.keysFor(id, ['onboarding', 'drill']).length > 0, `${id} has no key`);
    }
  });

  test('Finish setup is filled only once the drill is done', () => {
    const at = (done: boolean) =>
      renderToStaticMarkup(
        createElement(KeysStep, {
          chrome: { ...chrome, dashes: { step: 5, of: 5 } },
          drill: done ? drillPreset('done') : DRILL_START,
          now: NOW,
          onKey: noop,
          onPick: noop,
          onFinish: noop,
        }),
      );
    assert.match(at(false), /Finish setup/);
    assert.equal(filled(at(true)), 1);
    assert.doesNotMatch(at(false), /Try the keys while you wait/, 'the step title is the head');
  });
});
