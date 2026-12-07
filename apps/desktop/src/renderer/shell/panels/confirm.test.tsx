import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { minimisedEntries, panelEntryId, selectMinimised } from '../MinimisedNav';
import type { Screen } from '../index';
import {
  answerOwner,
  askOwner,
  cancelAsks,
  panelAskCopy,
  recipients,
  resetAsksForTest,
  type PanelAsk,
} from './confirm';
import { PanelConfirm } from './PanelConfirm';
import type { InstalledPanel } from './installs';

// Made-up panels and addresses only.

const SEND: PanelAsk = {
  op: 'send',
  panel: 'Test board',
  subject: 'Launch plan',
  to: ['sam@team.example'],
};

test('the card says which panel asks, what it acts on and who it goes to', () => {
  assert.deepEqual(panelAskCopy(SEND), {
    question: 'Send “Launch plan”?',
    consequence: "Test board asks to send it to sam@team.example. This can't be undone.",
    confirmLabel: 'Send',
    cancelLabel: "Don't send",
    destructive: false,
  });
  const gone = panelAskCopy({ ...SEND, op: 'deleteForever', subject: '', to: [] });
  assert.equal(gone.question, 'Delete this conversation forever?');
  assert.equal(gone.destructive, true, 'Cancel is the default row');
  const many = ['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example', 'e@x.example'];
  assert.equal(recipients(many), 'a@x.example, b@x.example, c@x.example and 2 more');
});

test('one card at a time: yes and no answer in order, and a closed panel answers no', async () => {
  resetAsksForTest();
  const first = askOwner(SEND);
  const second = askOwner({ ...SEND, op: 'forward' });
  const other = askOwner({ ...SEND, panel: 'Other board' });
  assert.match(renderToStaticMarkup(<PanelConfirm />), /Send “Launch plan”\?/);
  answerOwner(true);
  assert.equal(await first, true);
  assert.match(renderToStaticMarkup(<PanelConfirm />), /Forward “Launch plan”\?/);
  answerOwner(false);
  assert.equal(await second, false);
  cancelAsks('Other board');
  assert.equal(await other, false);
  assert.equal(renderToStaticMarkup(<PanelConfirm />), '', 'no card is left open');
});

const PANEL = {
  manifest: {
    name: 'test-board',
    title: 'Test board',
    mail: 'all',
    depth: 'record',
    commands: [],
    irreversible: [],
  },
  source: 'user',
  grant: { mail: 'all', depth: 'record', irreversible: [] },
  asksMore: false,
} as unknown as InstalledPanel;

test('the minimised sidebar lists panels that may load, after the places, and opens them', () => {
  const none = minimisedEntries({});
  const entries = minimisedEntries({}, [PANEL]);
  assert.deepEqual(entries.slice(0, none.length), none);
  assert.deepEqual(entries.slice(none.length), [
    { kind: 'separator' },
    { kind: 'item', id: panelEntryId('test-board'), label: 'Test board', icon: 'monitor' },
  ]);
  assert.deepEqual(minimisedEntries({}, [{ ...PANEL, grant: null } as never]), none);
  const went: Screen[] = [];
  selectMinimised(panelEntryId('test-board'), [PANEL], screen => went.push(screen));
  assert.deepEqual(went, [{ label: 'Test board', panel: 'test-board' }]);
});
