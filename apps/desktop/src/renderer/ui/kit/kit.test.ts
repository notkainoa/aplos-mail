import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { PaperColorToken, RowProps } from '@aplos/contract/panels/kit';
import { ariaChord, chordParts, chordsFor, displayChord } from './chord';
import { asFake, fakeDocument, fakeEvent, find, findAll } from './fakeDom.test';
import { createPaperKit } from './index';
import { ROW_REM, rowWindow, scrollToShow } from './list';
import { isSafeColor, themeTokensFrom } from './theme';

function colors(value: string): Record<PaperColorToken, string> {
  return Object.fromEntries(PAPER_COLOR_TOKENS.map(token => [token, value])) as Record<
    PaperColorToken,
    string
  >;
}

// ---------- chords ----------

test('a keys-file chord reads as one keycap, modifiers in macOS order', () => {
  assert.equal(displayChord('e'), 'E');
  assert.equal(displayChord('shift+r'), '⇧R');
  assert.equal(displayChord('alt+ArrowDown'), '⌥↓');
  assert.equal(displayChord('shift+cmd+ctrl+k'), '⌃⇧⌘K');
  assert.equal(displayChord('Enter'), '↩');
  assert.equal(displayChord('shift++'), '⇧+');
  assert.deepEqual(chordParts('meta+Backspace'), { mods: ['⌘'], key: '⌫' });
});

test('aria-keyshortcuts names the chord the way a screen reader reads it', () => {
  assert.equal(ariaChord('shift+r'), 'Shift+R');
  assert.equal(ariaChord('alt+ArrowDown'), 'Alt+ArrowDown');
  assert.equal(ariaChord('Enter'), 'Enter');
});

test('chordsFor picks a command’s chords from the core’s keys message, in order', () => {
  const bindings = [
    { context: 'list', chord: 'e', command: 'done' },
    { context: 'reader', chord: 'y', command: 'done' },
    { context: 'list', chord: 'j', command: 'next' },
  ];
  assert.deepEqual(chordsFor(bindings, 'done'), ['e', 'y']);
  assert.deepEqual(chordsFor(bindings, 'done', 'list'), ['e']);
  assert.deepEqual(chordsFor(bindings, 'missing'), []);
});

// ---------- theme ----------

test('applyTheme sets every Paper colour token on the root, and night marks data-theme', () => {
  const { doc, fake } = fakeDocument();
  const kit = createPaperKit(doc);
  kit.applyTheme({ scheme: 'night', colors: colors('#101010') });
  const root = fake.documentElement;
  for (const token of PAPER_COLOR_TOKENS)
    assert.equal(root.style.getPropertyValue(token), '#101010', token);
  assert.equal(root.getAttribute('data-theme'), 'dark');
  assert.equal(root.getAttribute('data-scheme'), 'night');
  assert.equal(root.getAttribute('data-theme-switching'), 'true');
  kit.applyTheme({ scheme: 'light', colors: colors('#fafafa') });
  assert.equal(root.hasAttribute('data-theme'), false);
  assert.equal(root.style.getPropertyValue('--accent'), '#fafafa');
});

test('applyTheme writes to the root it is given and drops a value that is not one colour', () => {
  const { doc } = fakeDocument();
  const kit = createPaperKit(doc);
  const root = doc.createElement('div');
  const theme = { ...colors('#202020'), '--ink': 'red; background: url(x)' };
  kit.applyTheme({ scheme: 'light', colors: theme }, root);
  assert.equal(asFake(root).style.getPropertyValue('--canvas'), '#202020');
  assert.equal(asFake(root).style.getPropertyValue('--ink'), '');
  assert.equal(isSafeColor('color-mix(in srgb, #000 6%, transparent)'), true);
  assert.equal(isSafeColor('#000}body{'), false);
});

test('themeTokensFrom reads the core’s theme message: unknown schemes are light, unknown tokens go', () => {
  const tokens = themeTokensFrom({
    scheme: 'sepia',
    colors: { '--ink': '#111111', '--glow': '#ffffff' },
  });
  assert.equal(tokens.scheme, 'light');
  assert.deepEqual(tokens.colors, { '--ink': '#111111' });
  assert.equal(themeTokensFrom({ scheme: 'night', colors: {} }).scheme, 'night');
});

// ---------- key hints ----------

test('a key hint shows one keycap per chord, joined by "or", and names them for assistive tech', () => {
  const { doc } = fakeDocument();
  const hint = createPaperKit(doc).keyHint({ keys: ['e', 'shift+y'], label: 'Done' });
  const caps = findAll(hint.element, 'kit-kbd');
  assert.deepEqual(
    caps.map(cap => cap.textContent),
    ['E', '⇧Y'],
  );
  assert.equal(find(hint.element, 'kit-keys__or').textContent, 'or');
  assert.equal(find(hint.element, 'kit-key-hint__label').textContent, 'Done');
  assert.equal(hint.element.getAttribute('aria-keyshortcuts'), 'E Shift+Y');
  hint.update({ keys: ['j'], label: undefined });
  assert.equal(findAll(hint.element, 'kit-kbd').length, 1);
  assert.equal(findAll(hint.element, 'kit-key-hint__label').length, 0);
});

// ---------- buttons ----------

test('a button presses on click, never while disabled, and update swaps its label in place', () => {
  const { doc } = fakeDocument();
  let presses = 0;
  const button = createPaperKit(doc).button({ label: 'Archive', onPress: () => (presses += 1) });
  const element = asFake(button.element);
  assert.equal(element.tagName, 'button');
  assert.equal(element.type, 'button');
  assert.equal(element.getAttribute('data-variant'), 'plain');
  element.click();
  assert.equal(presses, 1);
  button.update({ disabled: true });
  element.click();
  element.dispatchEvent(fakeEvent('click'));
  assert.equal(presses, 1);
  button.update({ disabled: false, label: 'Archived' });
  assert.equal(find(element, 'kit-button__label').textContent, 'Archived');
  assert.equal(button.element, element as unknown as HTMLElement);
});

test('primary shows its keys on the button; plain and quiet keep them for the tooltip', () => {
  const { doc } = fakeDocument();
  const kit = createPaperKit(doc);
  const primary = kit.button({
    label: 'Send',
    variant: 'primary',
    keyHint: { keys: ['cmd+Enter'] },
    onPress() {},
  });
  assert.equal(find(primary.element, 'kit-kbd').textContent, '⌘↩');
  assert.equal(primary.element.getAttribute('aria-keyshortcuts'), 'Meta+Enter');
  const quiet = kit.button({
    label: 'Later',
    variant: 'quiet',
    keyHint: { keys: ['h'] },
    onPress() {},
  });
  assert.equal(findAll(quiet.element, 'kit-kbd').length, 0);
  assert.equal(quiet.element.getAttribute('aria-keyshortcuts'), 'H');
  asFake(quiet.element).dispatchEvent(fakeEvent('focusin'));
  const tip = find(quiet.element, 'kit-tip');
  assert.equal(tip.getAttribute('role'), 'tooltip');
  assert.equal(find(tip, 'kit-tip__label').textContent, 'Later');
  assert.equal(find(tip, 'kit-kbd').textContent, 'H');
  asFake(quiet.element).dispatchEvent(fakeEvent('focusout'));
  assert.equal(findAll(quiet.element, 'kit-tip').length, 0);
});

test('destroy removes the element and every listener', () => {
  const { doc } = fakeDocument();
  const host = asFake(doc.createElement('div'));
  const button = createPaperKit(doc).button({ label: 'Snooze', onPress() {} });
  host.appendChild(asFake(button.element));
  button.destroy();
  assert.equal(host.children.length, 0);
  assert.equal(asFake(button.element).listenerCount(), 0);
});

// ---------- rows ----------

const ROW: RowProps = {
  id: 'row-1',
  primary: 'Ada Park',
  secondary: 'Thursday’s walk',
  muted: 'Meet at the north gate at nine',
  meta: '9:41 AM',
};

test('a row lays out primary, one calm line and meta, and opens on click', () => {
  const { doc } = fakeDocument();
  let opened = 0;
  const row = createPaperKit(doc).row({ ...ROW, onOpen: () => (opened += 1) });
  const element = asFake(row.element);
  assert.equal(element.getAttribute('role'), 'option');
  assert.equal(element.id, 'row-1');
  assert.equal(element.getAttribute('data-density'), 'comfortable');
  assert.equal(find(element, 'kit-row__primary').textContent, 'Ada Park');
  assert.equal(find(element, 'kit-row__secondary').textContent, 'Thursday’s walk');
  assert.equal(find(element, 'kit-row__muted').textContent, 'Meet at the north gate at nine');
  assert.equal(find(element, 'kit-row__meta').textContent, '9:41 AM');
  find(element, 'kit-row__primary').dispatchEvent(fakeEvent('click'));
  assert.equal(opened, 1);
});

test('unread and focus are attributes the stylesheet reads (weight, never a dot)', () => {
  const { doc } = fakeDocument();
  const row = createPaperKit(doc).row({ ...ROW, unread: true });
  assert.equal(row.element.getAttribute('data-unread'), 'true');
  assert.equal(row.element.getAttribute('aria-selected'), 'false');
  assert.equal(findAll(row.element, 'kit-row__dot').length, 0);
  row.update({ focused: true, unread: false });
  assert.equal(row.element.getAttribute('aria-selected'), 'true');
  assert.equal(row.element.getAttribute('data-cursor'), 'true');
  assert.equal(row.element.hasAttribute('data-unread'), false);
});

test('a refused write shows the plain reason and Retry; Retry retries and does not open', () => {
  const { doc } = fakeDocument();
  let retried = 0;
  let opened = 0;
  const row = createPaperKit(doc).row({
    ...ROW,
    onOpen: () => (opened += 1),
    error: { reason: 'Couldn’t mark done.', onRetry: () => (retried += 1) },
  });
  assert.equal(row.element.getAttribute('data-state'), 'refused');
  assert.equal(find(row.element, 'kit-row__reason').textContent, 'Couldn’t mark done.');
  assert.equal(findAll(row.element, 'kit-row__secondary').length, 0);
  const retry = find(row.element, 'kit-row__retry');
  assert.equal(retry.textContent, 'Retry');
  assert.equal(retry.tagName, 'span', 'an option holds no nested control');
  retry.dispatchEvent(fakeEvent('click'));
  assert.deepEqual([retried, opened], [1, 0]);
  row.update({ error: undefined });
  assert.equal(row.element.hasAttribute('data-state'), false);
  assert.equal(findAll(row.element, 'kit-row__retry').length, 0);
});

// ---------- lists ----------

interface Note {
  readonly id: string;
  readonly who: string;
}

function notes(count: number): Note[] {
  return Array.from({ length: count }, (_, index) => ({ id: `n${index}`, who: `Person ${index}` }));
}

function listProps(items: readonly Note[], focusIndex = 0) {
  return {
    items,
    key: (note: Note) => note.id,
    row: (note: Note): RowProps => ({ id: `row-${note.id}`, primary: note.who, meta: 'Mon' }),
    density: 'comfortable' as const,
    focusIndex,
    label: 'Today',
  };
}

test('row heights match the density tokens in tokens.css', () => {
  const css = readFileSync(new URL('../generated/tokens.css', import.meta.url), 'utf8');
  const rem = (name: string) => Number(new RegExp(`${name}: ([\\d.]+)rem;`).exec(css)?.[1]);
  assert.deepEqual(ROW_REM, {
    roomy: rem('--row-roomy'),
    comfortable: rem('--row'),
    compact: rem('--row-compact'),
  });
});

test('the row window covers the viewport plus overscan and clamps to the list', () => {
  assert.deepEqual(rowWindow(0, 40, 0, 400), { first: 0, last: -1 });
  assert.deepEqual(rowWindow(1000, 40, 0, 400), { first: 0, last: 16 });
  assert.deepEqual(rowWindow(1000, 40, 4000, 400), { first: 94, last: 116 });
  assert.deepEqual(rowWindow(12, 40, 0, 400), { first: 0, last: 11 });
});

test('scrollToShow moves as little as it can to bring a row into view', () => {
  assert.equal(scrollToShow(2, 40, 0, 400), 0);
  assert.equal(scrollToShow(12, 40, 0, 400), 120);
  assert.equal(scrollToShow(1, 40, 200, 400), 40);
});

test('a long list draws only a window of rows, each placed by index', () => {
  const { doc } = fakeDocument();
  const list = createPaperKit(doc).list(listProps(notes(5000)));
  const rows = findAll(list.element, 'kit-row');
  assert.ok(rows.length > 0 && rows.length < 60, `drew ${rows.length}`);
  assert.equal(rows[3]?.style.getPropertyValue('--kit-index'), '3');
  assert.equal(rows[3]?.getAttribute('aria-posinset'), '4');
  assert.equal(rows[3]?.getAttribute('aria-setsize'), '5000');
  assert.equal(find(list.element, 'kit-list__track').style.getPropertyValue('--kit-count'), '5000');
  assert.equal(find(list.element, 'kit-list__label-text').textContent, 'Today');
  assert.equal(find(list.element, 'kit-list__count').textContent, '5000');
});

test('scrolling keeps the focused row mounted and rows in index order, either way', () => {
  const { doc } = fakeDocument();
  const list = createPaperKit(doc).list(listProps(notes(5000)));
  const viewport = find(list.element, 'kit-list__viewport');
  const order = (): number[] =>
    findAll(list.element, 'kit-row').map(row => Number(row.style.getPropertyValue('--kit-index')));
  const ascending = (indices: number[]): boolean =>
    indices.every((v, i) => i === 0 || v > (indices[i - 1] as number));
  viewport.scrollTop = 4000;
  viewport.dispatchEvent(fakeEvent('scroll'));
  const active = viewport.getAttribute('aria-activedescendant');
  assert.equal(active, 'row-n0');
  assert.ok(
    findAll(list.element, 'kit-row').some(row => row.id === active),
    'the active option is in the DOM',
  );
  assert.ok(ascending(order()), `order after scrolling down: ${order().join(',')}`);
  viewport.scrollTop = 2000;
  viewport.dispatchEvent(fakeEvent('scroll'));
  assert.ok(ascending(order()), `order after scrolling up: ${order().join(',')}`);
  assert.equal(order()[0], 0);
});

test('focus moves with state in the same call: activedescendant, aria-selected and the cursor', () => {
  const { doc } = fakeDocument();
  const list = createPaperKit(doc).list(listProps(notes(10)));
  const viewport = find(list.element, 'kit-list__viewport');
  const cursor = find(list.element, 'kit-list__cursor');
  assert.equal(viewport.getAttribute('role'), 'listbox');
  assert.equal(viewport.getAttribute('aria-label'), 'Today');
  assert.equal(viewport.getAttribute('aria-activedescendant'), 'row-n0');
  list.update({ focusIndex: 3 });
  assert.equal(viewport.getAttribute('aria-activedescendant'), 'row-n3');
  assert.equal(cursor.style.getPropertyValue('--kit-index'), '3');
  const selected = findAll(list.element, 'kit-row').filter(
    row => row.getAttribute('aria-selected') === 'true',
  );
  assert.deepEqual(
    selected.map(row => row.id),
    ['row-n3'],
  );
  assert.equal(selected[0]?.getAttribute('data-in-list'), 'true');
  list.update({ focusIndex: 4 });
  assert.equal(cursor.getAttribute('data-rapid'), 'true', 'a key repeat jumps the cursor');
  list.update({ focusIndex: 99 });
  assert.equal(
    viewport.getAttribute('aria-activedescendant'),
    'row-n9',
    'focus clamps to the list',
  );
});

test('a click focuses the row (reporting it) then opens it; rows keep their element across updates', () => {
  const { doc } = fakeDocument();
  const changes: number[] = [];
  const opened: string[] = [];
  const props = listProps(notes(6));
  const list = createPaperKit(doc).list({
    ...props,
    row: (note: Note) => ({ ...props.row(note), onOpen: () => opened.push(note.id) }),
    onFocusChange: index => changes.push(index),
  });
  const before = findAll(list.element, 'kit-row')[2];
  find(before as never, 'kit-row__primary').dispatchEvent(fakeEvent('click'));
  assert.deepEqual(changes, [2]);
  assert.deepEqual(opened, ['n2']);
  assert.equal(find(list.element, 'kit-list__cursor').getAttribute('data-rapid'), 'true');
  list.update({ focusIndex: 2 });
  assert.equal(findAll(list.element, 'kit-row')[2], before);
});

test('removing an item drops its row; an empty list keeps its label showing 0 and hides the cursor', () => {
  const { doc } = fakeDocument();
  const items = notes(3);
  const list = createPaperKit(doc).list(listProps(items, 1));
  list.update({ items: items.filter(note => note.id !== 'n1') });
  assert.deepEqual(
    findAll(list.element, 'kit-row').map(row => row.id),
    ['row-n0', 'row-n2'],
  );
  list.update({ items: [] });
  assert.equal(findAll(list.element, 'kit-row').length, 0);
  assert.equal(find(list.element, 'kit-list__count').textContent, '0');
  assert.equal(find(list.element, 'kit-list__label').hidden, false);
  assert.equal(find(list.element, 'kit-list__cursor').hidden, true);
  assert.equal(
    find(list.element, 'kit-list__viewport').hasAttribute('aria-activedescendant'),
    false,
  );
});

test('density sets the list’s row height and every row’s', () => {
  const { doc } = fakeDocument();
  const list = createPaperKit(doc).list({ ...listProps(notes(2)), density: 'compact' });
  assert.equal(list.element.getAttribute('data-density'), 'compact');
  assert.equal(findAll(list.element, 'kit-row')[0]?.getAttribute('data-density'), 'compact');
  list.update({ density: 'roomy' });
  assert.equal(findAll(list.element, 'kit-row')[1]?.getAttribute('data-density'), 'roomy');
});
