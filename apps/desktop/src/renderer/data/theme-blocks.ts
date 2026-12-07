/**
 * The theme on screen (RETHINK Part 3 item 26): the mail window starts the theme driver before its first paint, fed by
 * the block loader's snapshot (`Blocks/read`, then every `Blocks/changed`). The active theme block's colours go on the
 * core's root, a switch in Settings or a fallback to Paper repaints at once, and every open panel gets the same theme
 * through its wall, light and night included.
 */
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import { blocksSource } from './index';
import {
  connectThemePort,
  createDocumentThemeDriver,
  type ThemeDriver,
} from '../ui/themeBlocks/driver';
import { themeBlockPort, type ThemeSnapshot } from '../ui/themeBlocks/port';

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
  const unpush = driver.subscribe(push);
  const unport = connectThemePort(driver, themeBlockPort(source));
  return () => {
    unport();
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
): ThemeDriver | null {
  if (running) return running;
  if (!source) return null;
  running = createDocumentThemeDriver();
  connectThemeBlocks(running, source, push);
  return running;
}
