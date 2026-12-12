/**
 * The theme on screen (RETHINK Part 3 item 26): the mail window starts the theme driver before its first paint, fed by
 * the block loader's snapshot (`Blocks/read`, then every `Blocks/changed`). The active theme block's colours go on the
 * core's root, a switch in Settings or a fallback to Paper repaints at once, and every open panel gets the same theme
 * through its wall, light and night included.
 */
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import { blocksSource } from './index';
import { createDocumentThemeDriver, type ThemeDriver } from '../ui/themeBlocks/driver';
import { themeStateOf, type ThemeSnapshot } from '../ui/themeBlocks/port';

/** Where theme snapshots come from: the data layer's blocks source. */
export interface ThemeSource {
  read(): Promise<ThemeSnapshot>;
  subscribe(onChange: (snapshot: ThemeSnapshot) => void): () => void;
}

/** Feeds `driver` from `source` and hands each theme change to `push`. Returns the stop. */
export function connectThemeBlocks(
  driver: ThemeDriver,
  source: ThemeSource,
  push: (theme: PanelTheme) => void,
): () => void {
  let live = true;
  let changed = false;
  const unpush = driver.subscribe(push);
  let unsubscribe: () => void;
  try {
    unsubscribe = source.subscribe(snapshot => {
      if (!live) return;
      changed = true;
      driver.offer(themeStateOf(snapshot));
    });
  } catch (error) {
    unpush();
    throw error;
  }
  let initial: Promise<ThemeSnapshot>;
  try {
    initial = source.read();
  } catch {
    initial = Promise.reject(new Error('theme read failed'));
  }
  void initial.then(
    snapshot => {
      if (live && !changed) driver.offer(themeStateOf(snapshot));
    },
    () => undefined,
  );
  return () => {
    if (!live) return;
    live = false;
    unsubscribe();
    unpush();
  };
}

let running: ThemeDriver | null = null;

/**
 * Starts the driver on the document root over the connected data layer (idempotent), handing each theme to `push`
 * (the open panels); null when no layer is connected.
 */
export function startThemeBlocks(
  push: (theme: PanelTheme) => void,
  source: ThemeSource | undefined = blocksSource(),
  createDriver: () => ThemeDriver = createDocumentThemeDriver,
): ThemeDriver | null {
  if (running) return running;
  if (!source) return null;
  const driver = createDriver();
  let stop: () => void;
  try {
    stop = connectThemeBlocks(driver, source, push);
  } catch (error) {
    driver.dispose();
    throw error;
  }
  let disposed = false;
  const handle: ThemeDriver = {
    ...driver,
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      driver.dispose();
      if (running === handle) running = null;
    },
  };
  running = handle;
  return handle;
}
