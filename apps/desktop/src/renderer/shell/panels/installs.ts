/**
 * Your code panels as the core page sees them (RETHINK.md Part 3 items 14, 19, 20 and 27): main lists the panels in the
 * data folder and what you granted each (shared/panel-install.ts); every manifest and grant is checked again here with
 * the contract's schemas. A panel of yours that has no grant, or now asks for more, gets the access sheet; its commands
 * join the registry only once it may load.
 */
import { useSyncExternalStore } from 'react';
import { PanelManifest, type PanelDepth } from '@aplos/contract/panels/manifest';
import { PanelGrant } from '@aplos/contract/panels/protocol';
import { CONTEXT_NAMES, type CommandSpec, type ContextName, type Registry } from '../../commands';
import type { PanelInstallBridge, PanelInstalls, PanelSource } from '../../../shared/panel-install';
import { grantFor } from './grant';

export interface InstalledPanel {
  readonly manifest: PanelManifest;
  readonly source: PanelSource;
  readonly grant: PanelGrant | null;
  readonly asksMore: boolean;
}

/** The panels main sent whose manifest and grant pass the contract's checks. */
export function checkInstalls(installs: PanelInstalls): InstalledPanel[] {
  return installs.panels.flatMap(panel => {
    const manifest = PanelManifest.safeParse(panel.manifest);
    const grant = panel.grant === null ? undefined : PanelGrant.safeParse(panel.grant);
    if (!manifest.success || (grant && !grant.success)) return [];
    return [{ ...panel, manifest: manifest.data, grant: grant?.data ?? null }];
  });
}

/** Ours, or one of yours you granted. */
export const mayLoad = (panel: InstalledPanel) =>
  panel.source === 'default' || panel.grant !== null;

/** One of yours with no grant yet, or whose manifest now asks for more. */
export const needsAccess = (panel: InstalledPanel) =>
  panel.source === 'user' && (panel.grant === null || panel.asksMore);

const CONTEXTS = new Set<string>(CONTEXT_NAMES);

/**
 * A panel's commands for the registry, `<panel>.<id>`, listed in the palette under Actions. They have no keys of the
 * core's: the panel runs its own while it has focus, and a keys file can bind them anywhere else.
 */
export function panelCommandSpecs(manifest: PanelManifest): CommandSpec[] {
  return manifest.commands.map(command => {
    const contexts = (command.contexts ?? []).filter(c => CONTEXTS.has(c)) as ContextName[];
    return {
      id: `${manifest.name}.${command.id}`,
      label: command.label,
      keys: [],
      contexts: contexts.length > 0 ? contexts : ['global'],
      group: 'Actions',
    };
  });
}

/** Gives the registry the commands of every panel that may load, and takes back those of the rest. Returns the names it set. */
export function syncPanelCommands(
  registry: Pick<Registry, 'setPanelCommands'>,
  panels: readonly InstalledPanel[],
  before: ReadonlySet<string>,
): Set<string> {
  const now = new Set<string>();
  for (const panel of panels.filter(mayLoad)) {
    try {
      registry.setPanelCommands(panel.manifest.name, panelCommandSpecs(panel.manifest));
      now.add(panel.manifest.name);
    } catch {
      // A command that takes a core id or key is refused whole; the panel still loads.
      registry.setPanelCommands(panel.manifest.name, []);
    }
  }
  for (const name of before) if (!now.has(name)) registry.setPanelCommands(name, []);
  return now;
}

const askKey = (panel: InstalledPanel) =>
  `${panel.manifest.name}:${JSON.stringify([panel.manifest.mail, panel.manifest.depth, panel.manifest.irreversible])}`;

/** The next panel to ask about: each ask once per run, so "Not now" is not asked again until it asks for something else. */
export function nextToAsk(
  panels: readonly InstalledPanel[],
  asked: Set<string>,
): InstalledPanel | undefined {
  const next = panels.find(panel => needsAccess(panel) && !asked.has(askKey(panel)));
  if (next) asked.add(askKey(next));
  return next;
}

function joinWords(words: readonly string[]): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** What it asks for, in plain words (item 20). */
export function askLine(manifest: PanelManifest): string {
  const mail =
    manifest.mail === 'all'
      ? 'all your mail'
      : `the ${joinWords(manifest.mail)} section${manifest.mail.length === 1 ? '' : 's'}`;
  const depth = manifest.depth === 'fullText' ? 'with the full text' : 'record only';
  return `It asks for ${mail}, ${depth}.`;
}

const ACTION_WORDS = { send: 'send', forward: 'forward', deleteForever: 'delete forever' } as const;

/** The irreversible actions it may ask for, or '' when none. */
export function actionsLine(manifest: PanelManifest): string {
  if (manifest.irreversible.length === 0) return '';
  const words = manifest.irreversible.map(action => ACTION_WORDS[action]);
  return `It may ask to ${joinWords(words)}. Aplos asks you each time.`;
}

/** The grant the sheet's choices make, or undefined when they leave the panel no mail. */
export function grantOf(
  manifest: PanelManifest,
  sections: readonly string[],
  depth: PanelDepth,
): PanelGrant | undefined {
  return grantFor(manifest, { mail: manifest.mail === 'all' ? 'all' : [...sections], depth });
}

let panels: readonly InstalledPanel[] = [];
const listeners = new Set<() => void>();
let started = false;

function bridge(): PanelInstallBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.aplosPanels;
}

function show(installs: PanelInstalls) {
  panels = checkInstalls(installs);
  for (const listener of listeners) listener();
}

function start() {
  const panelBridge = bridge();
  if (started || !panelBridge) return;
  started = true;
  panelBridge.subscribe(show);
  panelBridge.list().then(show, () => undefined);
}

export function subscribePanels(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const getPanels = () => panels;

export function usePanels(): readonly InstalledPanel[] {
  return useSyncExternalStore(subscribePanels, getPanels, getPanels);
}

/** Keeps the access sheet's answer in the data folder (main writes it). */
export async function grantPanel(name: string, grant: PanelGrant): Promise<void> {
  const panelBridge = bridge();
  if (!panelBridge) throw new Error('Panels need the desktop app.');
  show(await panelBridge.grant(name, grant));
}

/** Settings → Blocks' Revoke: the panel stops loading until you add it again. */
export async function revokePanel(name: string): Promise<void> {
  const panelBridge = bridge();
  if (!panelBridge) throw new Error('Panels need the desktop app.');
  show(await panelBridge.revoke(name));
}

/** Undo for Revoke: main puts back `grant` and what the manifest had asked for, if it is still the last revoked. */
export async function restorePanel(name: string, grant: PanelGrant): Promise<void> {
  const panelBridge = bridge();
  if (!panelBridge) throw new Error('Panels need the desktop app.');
  show(await panelBridge.restore(name, grant));
}

/** What you granted, in plain words, for Settings → Blocks. */
export function grantLine(grant: PanelGrant): string {
  const mail =
    grant.mail === 'all'
      ? 'All mail'
      : `The ${joinWords(grant.mail)} section${grant.mail.length === 1 ? '' : 's'}`;
  return `${mail}, ${grant.depth === 'fullText' ? 'with the full text' : 'record only'}.`;
}

export interface PanelGrantRow {
  readonly name: string;
  readonly title: string;
  readonly access: string;
}

let rowsOf: { panels: readonly InstalledPanel[]; rows: readonly PanelGrantRow[] } | undefined;

/** Your granted panels as Settings → Blocks lists them; the same array until the panels change. */
export function grantedRows(): readonly PanelGrantRow[] {
  if (rowsOf?.panels !== panels) {
    const rows = panels.flatMap(panel =>
      panel.source === 'user' && panel.grant
        ? [
            {
              name: panel.manifest.name,
              title: panel.manifest.title,
              access: grantLine(panel.grant),
            },
          ]
        : [],
    );
    rowsOf = { panels, rows };
  }
  return rowsOf.rows;
}

/** Settings → Blocks' port: Revoke resolves with the Undo that puts the same grant back. */
export const settingsPanels = {
  list: grantedRows,
  subscribe: subscribePanels,
  async revoke(name: string): Promise<(() => Promise<void>) | undefined> {
    const grant = panels.find(panel => panel.manifest.name === name)?.grant;
    await revokePanel(name);
    return grant ? () => restorePanel(name, grant) : undefined;
  },
};

/** Tests and previews: what main would have sent. */
export function showPanelsForTest(installs: PanelInstalls): void {
  show(installs);
}
