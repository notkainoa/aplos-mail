import test from 'node:test';
import assert from 'node:assert/strict';
import { RESERVED_CHORDS } from '@aplos/contract/panels/manifest';
import {
  PANEL_CHORDS,
  PANEL_KEY_CHANNEL,
  PANEL_KEY_EVENT,
  panelChordOfInput,
  panelKeyEvent,
  parsePanelKeyMessage,
  type PanelInput,
} from '../../src/shared/panel-keys';
import { relayPanelKey, type PanelRelayContents } from '../../src/host/panels/keys';
import { chordOfEvent } from '../../src/renderer/shell/panels/keys';

// Main's gate for Esc, Cmd+K and Ctrl+K over a panel frame, against a fake WebContents: the chord is cancelled
// before the frame sees it and relayed; preload's check and the renderer's reader take nothing else.

const key = (k: string, mods: Partial<PanelInput> = {}): PanelInput => ({
  type: 'keyDown',
  key: k,
  shift: false,
  control: false,
  alt: false,
  meta: false,
  isComposing: false,
  ...mods,
});

function window(focusedUrl: string | null, child = true) {
  const mainFrame = { url: 'file:///app/dist/renderer/index.html' };
  const sent: unknown[] = [];
  const focusedFrame =
    focusedUrl === null
      ? mainFrame
      : { url: focusedUrl, parent: child ? mainFrame : { url: 'aplos-panel://other/index.html' } };
  const contents: PanelRelayContents = {
    isDestroyed: () => false,
    mainFrame,
    focusedFrame,
    send: (channel, message) => void sent.push([channel, message]),
  };
  return { contents, sent };
}

function press(contents: PanelRelayContents, input: PanelInput) {
  let cancelled = false;
  const relayed = relayPanelKey(contents, input, {
    preventDefault: () => {
      cancelled = true;
    },
  });
  return { relayed, cancelled };
}

test('the shared chord list is the contract reserved list', () => {
  assert.deepEqual([...PANEL_CHORDS], [...RESERVED_CHORDS]);
});

test('Esc, Cmd+K and Ctrl+K in a panel frame are cancelled before it sees them, and relayed', () => {
  for (const [input, chord] of [
    [key('Escape'), 'escape'],
    [key('Escape', { shift: true }), 'escape'],
    [key('k', { meta: true }), 'meta+k'],
    [key('K', { meta: true }), 'meta+k'],
    [key('k', { control: true }), 'ctrl+k'],
  ] as const) {
    const { contents, sent } = window('aplos-panel://triage/index.html');
    assert.deepEqual(press(contents, input), { relayed: true, cancelled: true }, chord);
    assert.deepEqual(sent, [[PANEL_KEY_CHANNEL, { chord }]]);
  }
});

test('every other key goes to the panel untouched', () => {
  for (const input of [
    key('j'),
    key('e'),
    key('k'),
    key('Enter'),
    key('k', { meta: true, shift: true }),
    key('k', { meta: true, control: true }),
    key('Escape', { meta: true }),
    key('Escape', { type: 'keyUp' }),
    key('Escape', { isComposing: true }),
  ]) {
    const { contents, sent } = window('aplos-panel://triage/index.html');
    assert.deepEqual(press(contents, input), { relayed: false, cancelled: false }, input.key);
    assert.deepEqual(sent, []);
  }
});

test('outside a panel frame main leaves the chord to the page, which catches it itself', () => {
  for (const [url, child] of [
    [null, true],
    [`aplos-mail://m/${'cd'.repeat(16)}/`, true],
    ['about:srcdoc', true],
    ['aplos-panel://triage/index.html', false],
  ] as const) {
    const { contents, sent } = window(url, child);
    assert.deepEqual(
      press(contents, key('Escape')),
      { relayed: false, cancelled: false },
      String(url),
    );
    assert.deepEqual(sent, []);
  }
});

test('preload and the renderer take exactly one reserved chord and nothing else', () => {
  assert.deepEqual(panelKeyEvent({ chord: 'meta+k' }), {
    type: PANEL_KEY_EVENT,
    payload: { chord: 'meta+k' },
  });
  for (const forged of [
    { chord: 'e' },
    { chord: 'escape', extra: 1 },
    Object.create({ chord: 'escape' }) as object,
    ['escape'],
    'escape',
    null,
  ])
    assert.equal(parsePanelKeyMessage(forged), null, JSON.stringify(forged));
  assert.equal(chordOfEvent({ type: PANEL_KEY_EVENT, payload: { chord: 'ctrl+k' } }), 'ctrl+k');
  assert.equal(chordOfEvent({ type: 'mail-key', payload: { chord: 'ctrl+k' } }), undefined);
  assert.equal(chordOfEvent({ type: PANEL_KEY_EVENT, payload: { chord: 'j' } }), undefined);
  assert.equal(panelChordOfInput(key('k', { alt: true, meta: true })), null);
});
