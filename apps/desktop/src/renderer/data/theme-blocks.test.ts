import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import { createThemeDriver, type ThemeDriverRoot } from '../ui/themeBlocks/driver';
import { HARBOR, LOW_INK_REASON } from '../ui/themeBlocks/fixtures';
import type { ThemeBlockView, ThemeSnapshot } from '../ui/themeBlocks/port';
import { panelGone, panelGreeted, themePanels } from '../shell/panels/open';
import { connectThemeBlocks, startThemeBlocks, type ThemeSource } from './theme-blocks';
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

function makeDriver() {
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
  const night = () => {
    attrs.set('data-theme', 'dark');
    flip?.();
  };
  return { driver, props, night };
}

async function setup(first: ThemeSnapshot) {
  const { driver, props, night } = makeDriver();
  const pushed: PanelTheme[] = [];
  const { source, change } = fakeSource(first);
  const stop = connectThemeBlocks(driver, source, theme => pushed.push(theme));
  await new Promise(resolve => setImmediate(resolve));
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeWall(got: PanelTheme[]): PanelWall {
  return {
    receive: async () => undefined,
    show: async () => undefined,
    command: () => undefined,
    theme: theme => void got.push(theme),
    close: () => undefined,
  };
}

test('a stale initial read resolving after a live change never overwrites the newer theme', async () => {
  const { driver, props } = makeDriver();
  const pending = deferred<ThemeSnapshot>();
  let listener: ((snapshot: ThemeSnapshot) => void) | undefined;
  const pushed: PanelTheme[] = [];
  const stop = connectThemeBlocks(
    driver,
    {
      read: () => pending.promise,
      subscribe(onChange) {
        listener = onChange;
        return () => (listener = undefined);
      },
    },
    theme => pushed.push(theme),
  );
  listener?.(snapshot(ZINC));
  assert.equal(props.get('--paper'), ZINC.light['--paper']);
  pending.resolve(snapshot(HARBOR));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(props.get('--paper'), ZINC.light['--paper']);
  assert.equal(props.has('--selection'), false);
  assert.equal(paper(pushed), ZINC.light['--paper']);
  stop();
});

test('stopping before the initial read resolves leaves the core and panels untouched', async () => {
  const { driver, props } = makeDriver();
  const pending = deferred<ThemeSnapshot>();
  const pushed: PanelTheme[] = [];
  const stop = connectThemeBlocks(
    driver,
    {
      read: () => pending.promise,
      subscribe: () => () => undefined,
    },
    theme => pushed.push(theme),
  );
  stop();
  pending.resolve(snapshot(HARBOR));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(props.size, 0);
  assert.equal(pushed.length, 0);
});

test('a rejected initial read keeps Paper and still applies later live changes', async () => {
  const { driver, props } = makeDriver();
  let listener: ((snapshot: ThemeSnapshot) => void) | undefined;
  const pushed: PanelTheme[] = [];
  const stop = connectThemeBlocks(
    driver,
    {
      read: () => Promise.reject(new Error('unavailable')),
      subscribe(onChange) {
        listener = onChange;
        return () => (listener = undefined);
      },
    },
    theme => pushed.push(theme),
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(props.size, 0);
  assert.equal(pushed.length, 0);
  listener?.(snapshot(ZINC));
  assert.equal(props.get('--paper'), ZINC.light['--paper']);
  assert.equal(paper(pushed), ZINC.light['--paper']);
  stop();
});

test('editing the active theme in place updates changed tokens and clears removed ones', async () => {
  const { props, pushed, change, stop } = await setup(snapshot(HARBOR));
  const edited: ThemeBlockView = {
    name: 'harbor',
    light: { '--paper': '#f4f7fa', '--accent': '#174d73' },
    night: { '--paper': '#141a21', '--accent': '#8ac0e6' },
  };
  change(snapshot(edited));
  assert.equal(props.get('--paper'), '#f4f7fa');
  assert.equal(props.get('--accent'), '#174d73');
  assert.equal(props.has('--selection'), false, 'a dropped token reverts to Paper');
  assert.equal(paper(pushed), '#f4f7fa');
  stop();
});

test('every panel that said hello gets the new theme through its wall', () => {
  const boardGot: PanelTheme[] = [];
  const readerGot: PanelTheme[] = [];
  const boardWall = makeWall(boardGot);
  const readerWall = makeWall(readerGot);
  const first: PanelTheme = { scheme: 'night', colors: {} as PanelTheme['colors'] };
  const second: PanelTheme = { scheme: 'light', colors: {} as PanelTheme['colors'] };
  panelGreeted('theme-board', boardWall);
  panelGreeted('theme-reader', readerWall);
  themePanels(first);
  panelGone('theme-board', boardWall);
  themePanels(second);
  panelGone('theme-reader', readerWall);
  assert.deepEqual(boardGot, [first]);
  assert.deepEqual(readerGot, [first, second]);
});

test('connectThemeBlocks stop is idempotent on double invocation', async () => {
  const { driver } = makeDriver();
  let unsubCalls = 0;
  const stop = connectThemeBlocks(
    driver,
    {
      read: async () => snapshot(HARBOR),
      subscribe: () => () => {
        unsubCalls += 1;
      },
    },
    () => undefined,
  );
  stop();
  stop();
  assert.equal(unsubCalls, 1);
});

test('startThemeBlocks returns null without a source, is idempotent, and dispose stops and clears running', async () => {
  assert.equal(
    startThemeBlocks(() => undefined, undefined),
    null,
  );

  let unsubCalls = 0;
  let listener: ((snap: ThemeSnapshot) => void) | undefined;
  const source: ThemeSource = {
    read: async () => snapshot(HARBOR),
    subscribe(onChange) {
      listener = onChange;
      return () => {
        unsubCalls += 1;
        listener = undefined;
      };
    },
  };
  const firstBuilt = makeDriver();
  const pushed: PanelTheme[] = [];
  const handle = startThemeBlocks(
    theme => pushed.push(theme),
    source,
    () => firstBuilt.driver,
  );
  assert.ok(handle);
  assert.equal(
    startThemeBlocks(
      () => undefined,
      source,
      () => makeDriver().driver,
    ),
    handle,
    'second start returns the live handle',
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(firstBuilt.props.get('--paper'), HARBOR.light['--paper']);
  const countBeforeDispose = pushed.length;

  handle.dispose();
  handle.dispose();
  assert.equal(unsubCalls, 1, 'dispose unsubscribes from BlocksSource once');
  listener?.(snapshot(ZINC));
  assert.equal(firstBuilt.props.get('--paper'), HARBOR.light['--paper']);
  assert.equal(pushed.length, countBeforeDispose);

  const secondBuilt = makeDriver();
  const restarted = startThemeBlocks(
    theme => pushed.push(theme),
    source,
    () => secondBuilt.driver,
  );
  assert.ok(restarted);
  assert.notEqual(restarted, handle, 'after dispose, a new start creates a fresh driver');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(secondBuilt.props.get('--paper'), HARBOR.light['--paper']);
  restarted.dispose();
});

test('startThemeBlocks disposes the created driver if source.subscribe throws', () => {
  let disposed = 0;
  const built = makeDriver();
  const tracked = {
    ...built.driver,
    dispose() {
      disposed += 1;
      built.driver.dispose();
    },
  };
  const brokenSource: ThemeSource = {
    read: async () => snapshot(),
    subscribe() {
      throw new Error('subscribe failed');
    },
  };
  assert.throws(
    () =>
      startThemeBlocks(
        () => undefined,
        brokenSource,
        () => tracked,
      ),
    /subscribe failed/,
  );
  assert.equal(disposed, 1);
});
