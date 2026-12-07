import test from 'node:test';
import assert from 'node:assert/strict';
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import { connectThemePort, createThemeDriver, type ThemeDriverRoot } from './driver';
import { HARBOR, HARBOR_STATE, LOW_INK_REASON, LOW_INK_STATE, PAPER_STATE } from './fixtures';
import { themeBlockPort, type ThemeSnapshot } from './port';

const PAPER = { light: '#ffffff', night: '#1a1a1a' };

function fakeRoot() {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  const root: ThemeDriverRoot & { attrs: Map<string, string>; props: Map<string, string> } = {
    attrs,
    props,
    style: {
      setProperty: (name: string, value: string | null) => void props.set(name, value ?? ''),
      removeProperty: (name: string) => {
        const was = props.get(name) ?? '';
        props.delete(name);
        return was;
      },
    },
    getAttribute: name => attrs.get(name) ?? null,
    setAttribute: (name, value) => void attrs.set(name, value),
    removeAttribute: name => void attrs.delete(name),
  };
  return root;
}

function setup() {
  const root = fakeRoot();
  const frames: (() => void)[] = [];
  let flip: (() => void) | undefined;
  const scheme = () => (root.attrs.get('data-theme') === 'dark' ? 'night' : 'light');
  const driver = createThemeDriver({
    root,
    read: token =>
      root.props.get(token) ?? (token === '--paper' ? PAPER[scheme()] : `paper(${token})`),
    afterFrame: callback => void frames.push(callback),
    watchScheme: onChange => {
      flip = onChange;
      return () => (flip = undefined);
    },
  });
  const sent: PanelTheme[] = [];
  driver.subscribe(theme => sent.push(theme));
  const setScheme = (next: 'light' | 'dark') => {
    root.attrs.set('data-theme', next);
    flip?.();
  };
  return { root, driver, sent, frames, setScheme };
}

test('your theme block sets the core tokens and goes to every panel', () => {
  const { root, driver, sent } = setup();
  driver.offer(HARBOR_STATE);
  assert.equal(root.props.get('--accent'), HARBOR.light['--accent']);
  assert.equal(root.props.get('--selection'), HARBOR.light['--selection']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].scheme, 'light');
  assert.equal(sent[0].colors['--accent'], HARBOR.light['--accent']);
  assert.equal(sent[0].colors['--ink'], 'paper(--ink)');
  assert.equal(driver.current(), sent[0]);
  assert.equal(driver.active(), HARBOR);
});

test('night swaps in the night colours live and tells the panels', () => {
  const { root, driver, sent, setScheme } = setup();
  driver.offer(HARBOR_STATE);
  setScheme('dark');
  assert.equal(root.props.get('--accent'), HARBOR.night['--accent']);
  assert.equal(root.props.get('--selection'), HARBOR.night['--selection']);
  assert.equal(sent.at(-1)?.scheme, 'night');
  assert.equal(sent.at(-1)?.colors['--accent'], HARBOR.night['--accent']);
});

test('Paper light and night: no overrides, the tokens come from tokens.css', () => {
  const { root, driver, sent, setScheme } = setup();
  driver.offer(HARBOR_STATE);
  driver.offer(PAPER_STATE);
  assert.equal(root.props.size, 0);
  assert.equal(sent.at(-1)?.colors['--paper'], PAPER.light);
  setScheme('dark');
  assert.equal(sent.at(-1)?.scheme, 'night');
  assert.equal(sent.at(-1)?.colors['--paper'], PAPER.night);
  assert.equal(driver.active(), undefined);
});

test('a picked theme that fails the contrast check is skipped: Paper runs and Settings gets the reason', () => {
  const { root, driver, sent } = setup();
  const skips: (string | undefined)[] = [];
  driver.subscribeSkipped(skip => skips.push(skip?.reason));
  driver.offer(HARBOR_STATE);
  driver.offer(LOW_INK_STATE);
  assert.equal(root.props.has('--accent'), false);
  assert.equal(sent.at(-1)?.colors['--paper'], PAPER.light);
  assert.equal(driver.active(), undefined);
  assert.deepEqual(driver.skipped(), { name: 'low-ink', reason: LOW_INK_REASON });
  driver.offer(HARBOR_STATE);
  assert.equal(driver.skipped(), undefined);
  assert.deepEqual(skips, [LOW_INK_REASON, undefined]);
});

test('every switch freezes transitions for its frame, and a second switch restarts the count', () => {
  const { root, driver, frames } = setup();
  driver.offer(HARBOR_STATE);
  assert.equal(root.attrs.get('data-theme-switching'), '');
  driver.offer(PAPER_STATE);
  frames.shift()?.();
  assert.equal(root.attrs.has('data-theme-switching'), true);
  frames.shift()?.();
  assert.equal(root.attrs.has('data-theme-switching'), false);
});

test('an unsafe colour never reaches the root', () => {
  const { root, driver } = setup();
  driver.offer({
    theme: { name: 'bad', light: { '--ink': 'red; --x: url(a)' }, night: {} },
    skipped: [],
  });
  assert.equal(root.props.has('--ink'), false);
});

test('the port reads the loader snapshot: the active theme and only the theme skips', async () => {
  let push: ((snapshot: ThemeSnapshot) => void) | undefined;
  const snapshot: ThemeSnapshot = {
    theme: HARBOR,
    broken: [
      { kind: 'keys', name: 'mine', reason: 'Not a theme.' },
      { kind: 'theme', name: 'low-ink', reason: LOW_INK_REASON },
    ],
  };
  const port = themeBlockPort({
    read: async () => snapshot,
    subscribe: onChange => {
      push = onChange;
      return () => (push = undefined);
    },
  });
  assert.deepEqual(await port.read(), {
    theme: HARBOR,
    skipped: [{ name: 'low-ink', reason: LOW_INK_REASON }],
  });
  const { driver, sent } = setup();
  const stop = connectThemePort(driver, port);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(driver.skipped()?.name, 'low-ink');
  push?.({ theme: HARBOR, broken: [] });
  assert.equal(sent.at(-1)?.colors['--accent'], HARBOR.light['--accent']);
  stop();
  assert.equal(push, undefined);
});
