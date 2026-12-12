import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PanelGrant } from '@aplos/contract/panels/protocol';
import { minimisedEntries, panelEntryId, selectMinimised } from '../MinimisedNav';
import type { Screen } from '../index';
import {
  answerOwner,
  askOwner,
  attachmentsFit,
  cancelAsks,
  panelAskCopy,
  recipients,
  recipientsFit,
  resetAsksForTest,
  type PanelAsk,
} from './confirm';
import { usePanelCore, type AppPanelCoreOptions } from './core';
import { PanelConfirm } from './PanelConfirm';
import type { InstalledPanel } from './installs';
import type { PanelCore } from './wall';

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
  assert.equal(recipients(many), many.join(', '), 'every recipient is named');
  assert.ok(recipientsFit(many));
  assert.ok(!recipientsFit(Array.from({ length: 40 }, (_, i) => `person${i}@team.example`)));
  const long = panelAskCopy({
    op: 'deleteForever',
    panel: 'Board',
    subject: 'x'.repeat(500),
    to: [],
  });
  assert.ok(long.question.length < 120, 'a long subject is shortened on the card');
  assert.ok(attachmentsFit(['roster.pdf', 'schedule.csv']));
  assert.ok(!attachmentsFit(Array.from({ length: 12 }, (_, i) => `doc-${i}.pdf`)));
  const longAttach = panelAskCopy({ ...SEND, attachments: ['z'.repeat(400)] });
  assert.ok(longAttach.consequence.length < 200, 'a long attachment name is shortened on the card');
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

test('usePanelCore rebuilds the core when grant, panelId or ownedDrafts changes', () => {
  const glob = globalThis as {
    window?: unknown;
    document?: unknown;
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  const prevWindow = glob.window;
  const prevDoc = glob.document;
  const prevAct = glob.IS_REACT_ACT_ENVIRONMENT;
  const doc = {
    nodeType: 9,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  glob.window = { HTMLIFrameElement: class {} };
  glob.document = { ...doc, activeElement: null };
  glob.IS_REACT_ACT_ENVIRONMENT = true;
  const container = {
    ...doc,
    nodeType: 1,
    tagName: 'DIV',
    textContent: '',
    ownerDocument: doc,
  } as unknown as Element;
  const seen: PanelCore[] = [];
  function Probe({ options }: { readonly options?: AppPanelCoreOptions }) {
    seen.push(usePanelCore('frame-1', 'Board', options));
    return null;
  }
  const grantA: PanelGrant = { mail: ['soccer'], depth: 'record', irreversible: [] };
  const grantB: PanelGrant = { mail: ['updates'], depth: 'record', irreversible: [] };
  const draftsA = new Set(['d1']);
  const root = createRoot(container);
  try {
    act(() => root.render(<Probe options={{ grant: grantA, panelId: 'board-a' }} />));
    act(() => root.render(<Probe options={{ grant: grantA, panelId: 'board-a' }} />));
    act(() => root.render(<Probe options={{ grant: grantB, panelId: 'board-a' }} />));
    act(() => root.render(<Probe options={{ grant: grantB, panelId: 'board-b' }} />));
    act(() =>
      root.render(<Probe options={{ grant: grantB, panelId: 'board-b', ownedDrafts: draftsA }} />),
    );
    assert.equal(seen[0], seen[1], 'same options keep the same core');
    assert.notEqual(seen[1], seen[2], 'grant change rebuilds core');
    assert.notEqual(seen[2], seen[3], 'panelId change rebuilds core');
    assert.notEqual(seen[3], seen[4], 'ownedDrafts change rebuilds core');
  } finally {
    act(() => root.unmount());
    glob.window = prevWindow;
    glob.document = prevDoc;
    glob.IS_REACT_ACT_ENVIRONMENT = prevAct;
  }
});
