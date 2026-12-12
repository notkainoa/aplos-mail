import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type { CoreToPanel } from '@aplos/contract/panels/protocol';
import { bundledDefaults } from '../../../../packages/engine/src/blocks/live/defaults';
import { openBlocksService } from '../../../../packages/engine/src/blocks/live/service';
import { checkThemeContrast } from '../../../../packages/engine/src/blocks/check/contrast';
import { checkBlockContent } from '../../../../packages/engine/src/blocks/loader/content-check';
import type { ThemeBlock } from '../../../../packages/engine/src/blocks/types';
import { nodeBlockFiles } from '../../src/host/blocks/files';
import { createFakeCore, fakeRecord } from '../../src/renderer/shell/panels/fake-core';
import { grantFor } from '../../src/renderer/shell/panels/grant';
import { createPanelWall } from '../../src/renderer/shell/panels/wall';
import {
  connectThemePort,
  createThemeDriver,
  type ThemeDriverRoot,
} from '../../src/renderer/ui/themeBlocks/driver';
import { HARBOR, LOW_INK, LOW_INK_REASON } from '../../src/renderer/ui/themeBlocks/fixtures';
import { themeBlockPort } from '../../src/renderer/ui/themeBlocks/port';

const json = (view: typeof HARBOR) => JSON.stringify({ light: view.light, night: view.night });

test('the story theme of your own passes B4 contrast, so the loader keeps it', () => {
  assert.deepEqual(checkThemeContrast(JSON.parse(json(HARBOR)) as ThemeBlock).reasons, []);
  assert.equal(checkBlockContent('theme', json(HARBOR)).ok, true);
});

test('the story theme that fails B4 contrast is skipped by the loader with the reason the stories show', () => {
  assert.equal(checkThemeContrast(JSON.parse(json(LOW_INK)) as ThemeBlock).ok, false);
  const check = checkBlockContent('theme', json(LOW_INK));
  assert.deepEqual(check, { ok: false, reason: LOW_INK_REASON });
});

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

const manifest = PanelManifest.parse({
  name: 'standin',
  title: 'Stand-in',
  mail: ['home'],
  depth: 'record',
  commands: [],
  irreversible: [],
});

async function until<T>(get: () => T | undefined, ms = 5_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = get();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}

test("a theme block's colours go from the real loader to the core's tokens and to a panel, light then night", async t => {
  const folder = await mkdtemp(join(tmpdir(), 'aplos-theme-blocks-'));
  await mkdir(join(folder, 'themes'));
  await writeFile(join(folder, 'themes/harbor.json'), json(HARBOR));
  const service = await openBlocksService({
    user: nodeBlockFiles(folder),
    defaults: bundledDefaults(),
    clock: { now: () => Date.UTC(2026, 11, 7) },
    chosenTheme: () => HARBOR.name,
  });
  t.after(async () => {
    await service.close();
    await rm(folder, { recursive: true, force: true });
  });

  const { root, attrs, props } = fakeRoot();
  let flip: (() => void) | undefined;
  const driver = createThemeDriver({
    root,
    read: token => props.get(token) ?? `paper(${token})`,
    afterFrame: callback => void callback(),
    watchScheme: onChange => {
      flip = onChange;
      return () => (flip = undefined);
    },
  });
  const port = themeBlockPort({ read: () => service.read(), subscribe: () => () => undefined });
  t.after(connectThemePort(driver, port));
  await until(() => driver.active());
  assert.equal(props.get('--accent'), HARBOR.light['--accent']);
  assert.equal(props.get('--selection'), HARBOR.light['--selection']);

  const posted: CoreToPanel[] = [];
  const core = { ...createFakeCore([fakeRecord('c1', 'home')]), theme: () => driver.current() };
  const wall = createPanelWall({
    manifest,
    grant: grantFor(manifest)!,
    core,
    post: message => posted.push(message),
  });
  t.after(driver.subscribe(theme => wall.theme(theme)));
  await wall.receive({ v: 1, type: 'hello', panel: 'standin' });
  const init = posted[0];
  assert.equal(init?.type, 'init');
  if (init?.type !== 'init') return;
  assert.equal(init.theme.scheme, 'light');
  assert.equal(init.theme.colors['--accent'], HARBOR.light['--accent']);

  attrs.set('data-theme', 'dark');
  flip?.();
  assert.equal(props.get('--accent'), HARBOR.night['--accent']);
  const update = posted.at(-1);
  assert.equal(update?.type, 'theme');
  if (update?.type !== 'theme') return;
  assert.equal(update.theme.scheme, 'night');
  assert.equal(update.theme.colors['--accent'], HARBOR.night['--accent']);
});
