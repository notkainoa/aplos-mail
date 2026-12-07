import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import { createThemeDriver, type ThemeDriverRoot } from '../ui/themeBlocks/driver';
import { HARBOR, LOW_INK_REASON } from '../ui/themeBlocks/fixtures';
import type { ThemeBlockView, ThemeSnapshot } from '../ui/themeBlocks/port';
import { panelGone, panelGreeted, themePanels } from '../shell/panels/open';
import { connectThemeBlocks, type ThemeSource } from './theme-blocks';
import type { PanelWall } from '../shell/panels/wall';

// Made-up theme blocks only: Harbor from the stories, Zinc here.
const ZINC: ThemeBlockView = {
  name: 'zinc',
  light: { '--paper': '#fafafa', '--accent': '#3f3f46' },
  night: { '--paper': '#18181b', '--accent': '#d4d4d8' },
};
const PAPER = { light: '#ffffff', night: '#1a1a1a' };

function fakeRoot() {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  const root: ThemeDriverRoot = {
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
  return { root, attrs, props };
}

function fakeSource(first: ThemeSnapshot) {
  let listener: ((snapshot: ThemeSnapshot) => void) | undefined;
  const source: ThemeSource = {
    read: async () => first,
    subscribe(onChange) {
      listener = onChange;
      return () => (listener = undefined);
    },
  };
  return { source, change: (snapshot: ThemeSnapshot) => listener?.(snapshot) };
}

const snapshot = (theme?: ThemeBlockView, broken: ThemeSnapshot['broken'] = []): ThemeSnapshot =>
  theme ? { theme, broken } : { broken };

async function setup(first: ThemeSnapshot) {
  const { root, attrs, props } = fakeRoot();
  let flip: (() => void) | undefined;
  const scheme = () => (attrs.get('data-theme') === 'dark' ? 'night' : 'light');
  const driver = createThemeDriver({
    root,
    read: token => props.get(token) ?? (token === '--paper' ? PAPER[scheme()] : `paper(${token})`),
    afterFrame: callback => callback(),
    watchScheme: onChange => {
      flip = onChange;
      return () => (flip = undefined);
    },
  });
  const pushed: PanelTheme[] = [];
  const { source, change } = fakeSource(first);
  const stop = connectThemeBlocks(driver, source, theme => pushed.push(theme));
  await new Promise(resolve => setImmediate(resolve));
  const night = () => {
    attrs.set('data-theme', 'dark');
    flip?.();
  };
  return { driver, props, pushed, change, night, stop };
}

const paper = (pushed: PanelTheme[]) => pushed.at(-1)?.colors['--paper'];

test('the window starts on the selected theme: the core and the panels both have its colours', async () => {
  const { driver, props, pushed } = await setup(snapshot(HARBOR));
  assert.equal(props.get('--paper'), HARBOR.light['--paper']);
  assert.equal(props.get('--selection'), HARBOR.light['--selection']);
  assert.equal(paper(pushed), HARBOR.light['--paper']);
  assert.deepEqual(pushed.at(-1), driver.current());
});

test('a switch in Settings repaints the core and every panel', async () => {
  const { props, pushed, change } = await setup(snapshot(HARBOR));
  change(snapshot(ZINC));
  assert.equal(props.get('--paper'), ZINC.light['--paper']);
  assert.equal(props.get('--accent'), ZINC.light['--accent']);
  assert.equal(props.has('--selection'), false, 'a token Zinc leaves out is Paper again');
  assert.equal(paper(pushed), ZINC.light['--paper']);
});

test('deleting the theme in use falls back to Paper on the core and in the panels', async () => {
  const { driver, props, pushed, change } = await setup(snapshot(HARBOR));
  change(snapshot());
  assert.equal(props.size, 0);
  assert.equal(paper(pushed), PAPER.light);
  assert.equal(driver.active(), undefined);
});

test('a broken theme falls back to Paper and keeps its reason for Settings', async () => {
  const { driver, props, pushed, change } = await setup(snapshot(HARBOR));
  change(snapshot(undefined, [{ kind: 'theme', name: 'harbor', reason: LOW_INK_REASON }]));
  assert.equal(props.size, 0);
  assert.equal(paper(pushed), PAPER.light);
  assert.deepEqual(driver.skipped(), { name: 'harbor', reason: LOW_INK_REASON });
});

test('light and night both follow the theme, on the core and in the panels', async () => {
  const { props, pushed, night } = await setup(snapshot(HARBOR));
  night();
  assert.equal(props.get('--paper'), HARBOR.night['--paper']);
  assert.equal(pushed.at(-1)?.scheme, 'night');
  assert.equal(paper(pushed), HARBOR.night['--paper']);
});

test('after the stop, nothing reaches the core or the panels', async () => {
  const { props, pushed, change, stop } = await setup(snapshot(HARBOR));
  const sent = pushed.length;
  stop();
  change(snapshot(ZINC));
  assert.equal(props.get('--paper'), HARBOR.light['--paper']);
  assert.equal(pushed.length, sent);
});

test('every panel that said hello gets the new theme through its wall', () => {
  const got: PanelTheme[] = [];
  const wall: PanelWall = {
    receive: async () => undefined,
    command: () => undefined,
    theme: theme => void got.push(theme),
    close: () => undefined,
  };
  const theme: PanelTheme = { scheme: 'night', colors: {} as PanelTheme['colors'] };
  panelGreeted('theme-board', wall);
  themePanels(theme);
  panelGone('theme-board', wall);
  themePanels(theme);
  assert.deepEqual(got, [theme]);
});
