/** What the reader panel draws (static markup, so the kit's buttons are empty slots here). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { BRIEF_RECORD, FULL_RECORD } from './fixtures';
import { ReaderPanel } from './ReaderPanel';
import { EMPTY_READER, load } from './readerPanelModel';

const noop = () => undefined;

test('a brief: the short version on top in the serif, then its facts', () => {
  const state = load(EMPTY_READER, BRIEF_RECORD).model.state;
  const html = renderToStaticMarkup(<ReaderPanel state={state} onCommand={noop} />);
  assert.match(html, /aplos-reader-panel__summary">Your desk lamp shipped/);
  assert.match(html, /<dt>Carrier<\/dt><dd>Parcel Post, 1Z-EXAMPLE-0042<\/dd>/);
  assert.ok(html.indexOf('summary') < html.indexOf('facts'));
  assert.doesNotMatch(html, /Why it’s here"/);
});

test('a full record draws no short version and never the body', () => {
  const state = load(EMPTY_READER, FULL_RECORD).model.state;
  const html = renderToStaticMarkup(<ReaderPanel state={state} onCommand={noop} />);
  assert.doesNotMatch(html, /aplos-reader-panel__summary/);
  assert.doesNotMatch(html, /<iframe/);
  assert.match(html, /Launch notes, can you look\?/);
});

test('I opens the reason, who decided, and both corrections', () => {
  const base = load(EMPTY_READER, FULL_RECORD).model.state;
  const html = renderToStaticMarkup(
    <ReaderPanel state={{ ...base, whyOpen: true }} onCommand={noop} />,
  );
  assert.match(html, /Mina asked you to look over the launch notes by Friday\./);
  assert.match(html, /Aplos read it and sorted it\. Not sure about this one\./);
  assert.match(html, /aria-label="Move to another section"/);
  assert.match(html, /aria-label="How it’s shown"/);
});

test('a refusal shows its plain reason', () => {
  const base = load(EMPTY_READER, BRIEF_RECORD).model.state;
  const refusal = {
    id: 'op-1',
    action: { op: 'done', conversationId: 'conv-brief' },
    reason: 'Couldn’t mark it done.',
  } as const;
  const html = renderToStaticMarkup(<ReaderPanel state={{ ...base, refusal }} onCommand={noop} />);
  assert.match(html, /role="alert">Couldn’t mark it done\./);
});
