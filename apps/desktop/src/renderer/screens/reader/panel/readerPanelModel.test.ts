/** The reader panel's own copy: what shows first, what a key changes at once, and how a refusal puts it back. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import { PanelToCore, type CoreToPanel } from '@aplos/contract/panels/protocol';
import { BRIEF_RECORD, FULL_RECORD, LINE_RECORD } from './fixtures';
import { READER_PANEL_MANIFEST } from './manifest';
import {
  EMPTY_READER,
  correction,
  load,
  propose,
  receive,
  retry,
  sectionStep,
  seeFull,
  shortStands,
} from './readerPanelModel';

const v = 1;

test('the manifest passes the contract and asks for the full text, nothing irreversible', () => {
  const manifest = PanelManifest.parse(READER_PANEL_MANIFEST);
  assert.equal(manifest.depth, 'fullText');
  assert.deepEqual(manifest.irreversible, []);
});

test('a brief or a line stands in for the email; a full record opens the email at once', () => {
  assert.equal(shortStands(BRIEF_RECORD), true);
  assert.equal(shortStands(LINE_RECORD), true);
  assert.equal(shortStands(FULL_RECORD), false);
  assert.equal(shortStands({ ...BRIEF_RECORD, facts: [] }), false);
  const brief = load(EMPTY_READER, BRIEF_RECORD);
  assert.equal(brief.model.state.mailOpen, false);
  assert.deepEqual(brief.send, []);
  const full = load(EMPTY_READER, FULL_RECORD);
  assert.equal(full.model.state.mailOpen, true);
  assert.deepEqual(full.send, [{ v, type: 'open', conversationId: 'conv-full' }]);
});

test('See full email asks the core to open it, once', () => {
  const step = seeFull(load(EMPTY_READER, BRIEF_RECORD).model);
  assert.equal(step.model.state.mailOpen, true);
  assert.deepEqual(step.send, [{ v, type: 'open', conversationId: 'conv-brief' }]);
  assert.deepEqual(seeFull(step.model).send, []);
  for (const message of step.send) PanelToCore.parse(message);
});

test('the section ladder stops at both ends', () => {
  assert.equal(sectionStep('updates', 'up'), 'needsYou');
  assert.equal(sectionStep('needsYou', 'up'), null);
  assert.equal(sectionStep('everythingElse', 'down'), null);
  assert.equal(sectionStep('custom', 'down'), null);
});

test('a correction shows at once, marked as yours; showing it in full opens the email', () => {
  const model = load(EMPTY_READER, BRIEF_RECORD).model;
  assert.equal(correction(model, { treatment: 'brief' }), null);
  const action = correction(model, { treatment: 'full' });
  assert.ok(action);
  const step = propose(model, 'op-1', action);
  assert.equal(step.model.state.record?.treatment, 'full');
  assert.equal(step.model.state.record?.decidedBy, 'you');
  assert.equal(step.model.state.mailOpen, true);
  assert.deepEqual(
    step.send.map(m => m.type),
    ['propose', 'open'],
  );
  for (const message of step.send) PanelToCore.parse(message);
});

test('a refusal puts the copy back with its reason, and Retry sends the same id', () => {
  const model = load(EMPTY_READER, BRIEF_RECORD).model;
  const moved = propose(model, 'op-7', {
    op: 'correct',
    conversationId: 'conv-brief',
    section: 'needsYou',
  });
  assert.equal(moved.model.state.record?.section, 'needsYou');
  const back = receive(moved.model, {
    v,
    type: 'refused',
    id: 'op-7',
    reason: 'Couldn’t move it. You’re offline.',
  });
  assert.equal(back.model.state.record?.section, 'updates');
  assert.equal(back.model.state.refusal?.reason, 'Couldn’t move it. You’re offline.');
  const again = retry(back.model);
  assert.deepEqual(again.send[0], {
    v,
    type: 'propose',
    id: 'op-7',
    action: { op: 'correct', conversationId: 'conv-brief', section: 'needsYou' },
  });
  assert.equal(again.model.state.refusal, null);
});

test('Done leaves at once and stays left when the core confirms', () => {
  const model = load(EMPTY_READER, BRIEF_RECORD).model;
  const done = propose(model, 'op-2', { op: 'done', conversationId: 'conv-brief' });
  assert.equal(done.model.state.left, 'done');
  const settled = receive(done.model, { v, type: 'confirmed', id: 'op-2' });
  assert.equal(settled.model.state.left, 'done');
  assert.equal(settled.model.pending.length, 0);
});

test('a change from elsewhere replaces the record unless one of ours is in flight', () => {
  const model = load(EMPTY_READER, BRIEF_RECORD).model;
  const update = { ...BRIEF_RECORD, short: 'Your lamp arrives Friday instead.' };
  const message: CoreToPanel = {
    v,
    type: 'changed',
    changes: [{ change: 'moved', record: update }],
  };
  assert.equal(receive(model, message).model.state.record?.short, update.short);
  const busy = propose(model, 'op-3', {
    op: 'read',
    conversationId: 'conv-brief',
    read: true,
  }).model;
  assert.equal(receive(busy, message).model.state.record?.short, BRIEF_RECORD.short);
});

test('a refused read says why in plain words', () => {
  const step = receive(EMPTY_READER, {
    v,
    type: 'readRefused',
    req: 'r1',
    reason: 'This conversation is gone.',
  });
  assert.equal(step.model.state.unreadable, 'This conversation is gone.');
});
