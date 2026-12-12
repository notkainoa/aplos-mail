/**
 * Opening a code panel in the pane (RETHINK.md Part 3 item 13): its screen, its sidebar row, and its palette commands.
 * A command run while the panel is not showing opens it first and reaches the panel once it has said hello.
 */
import { navigate, type Screen } from '../index';
import type { PanelTheme } from '@aplos/contract/panels/protocol';
import type { PanelWall } from './wall';
import { mayLoad, type InstalledPanel } from './installs';

type Named = Pick<InstalledPanel, 'manifest'>;

/** The screen that shows `panel` in the pane. */
export function panelScreen(panel: Named): Screen {
  return { label: panel.manifest.title, panel: panel.manifest.name };
}

/** The panel a screen shows, or null for every other screen. */
export function shownPanel(screen: Screen): string | null {
  return typeof screen === 'string' ? null : (screen.panel ?? null);
}

const CONVERSATION_PANELS: ReadonlySet<string> = new Set(['reader']);

/** A panel the core shows inside an open conversation (the reader): it opens only from one, never on its own. */
export function opensWithConversation(panel: Named): boolean {
  return CONVERSATION_PANELS.has(panel.manifest.name);
}

/** The panel by name, when it may load. */
export function loadablePanel(
  panels: readonly InstalledPanel[],
  name: string,
): InstalledPanel | undefined {
  return panels.find(panel => panel.manifest.name === name && mayLoad(panel));
}

const waiting = new Map<string, string>();
const walls = new Map<string, PanelWall>();

/** Whether `panel` currently has a live, greeted wall mounted in the pane. */
export function panelShowing(panel: Named): boolean {
  return walls.has(panel.manifest.name);
}

/** Shows the panel; `command` (its manifest id) is sent once the panel says hello. Conversation panels never open bare. */
export function openPanel(panel: Named, command?: string): void {
  if (opensWithConversation(panel)) return;
  if (command) waiting.set(panel.manifest.name, command);
  navigate(panelScreen(panel));
}

/** The palette ran `<panel>.<id>`: straight to the panel when it is showing, else open it and send it then; a conversation panel is never opened bare. */
export function runPanelCommand(panel: Named, id: string): void {
  const wall = walls.get(panel.manifest.name);
  if (wall) wall.command(id);
  else if (!opensWithConversation(panel)) openPanel(panel, id);
}

/** The panel said hello on `wall`: a command that waited for it goes now. */
export function panelGreeted(name: string, wall: PanelWall): void {
  walls.set(name, wall);
  const command = waiting.get(name);
  waiting.delete(name);
  if (command) wall.command(command);
}

/** The panel's wall closed (the frame reloaded or left the pane). */
export function panelGone(name: string, wall: PanelWall): void {
  if (walls.get(name) === wall) walls.delete(name);
}

/** The core re-themed (a theme block, a fallback to Paper, light or night): every panel that said hello gets it. */
export function themePanels(theme: PanelTheme): void {
  for (const wall of [...walls.values()]) wall.theme(theme);
}
