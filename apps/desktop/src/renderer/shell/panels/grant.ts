/**
 * The owner's grant for one panel (RETHINK Part 3 item 14): which mail it may see (all, or named sections) and how
 * deep (the record, or the full text too). The wall answers only inside it; it is never more than the manifest asked.
 */
import {
  IRREVERSIBLE_ACTIONS,
  type IrreversibleAction,
  type PanelManifest,
  type PanelMail,
} from '@aplos/contract/panels/manifest';
import type { PanelGrant } from '@aplos/contract/panels/protocol';

/** What the owner chose when adding the panel; anything left out takes the manifest's ask. */
export type OwnerChoice = Partial<PanelGrant>;

const KNOWN_IRREVERSIBLE = new Set<string>(IRREVERSIBLE_ACTIONS);

function uniqueSections(sections: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    if (typeof section !== 'string' || section.length === 0 || seen.has(section)) continue;
    seen.add(section);
    out.push(section);
  }
  return out;
}

function narrowMail(asked: PanelMail, chosen: PanelMail | undefined): PanelMail | undefined {
  if (!chosen) return asked === 'all' ? 'all' : uniqueSections(asked);
  if (asked === 'all') {
    if (chosen === 'all') return 'all';
    const picked = uniqueSections(chosen);
    return picked.length > 0 ? picked : undefined;
  }
  const allowed = uniqueSections(asked);
  if (chosen === 'all') return allowed.length > 0 ? allowed : undefined;
  const wanted = new Set(uniqueSections(chosen));
  const both = allowed.filter(section => wanted.has(section));
  return both.length > 0 ? both : undefined;
}

function narrowIrreversible(
  asked: readonly IrreversibleAction[],
  chosen: readonly IrreversibleAction[] | undefined,
): IrreversibleAction[] {
  const wanted = chosen ? new Set<string>(chosen) : undefined;
  const seen = new Set<string>();
  const out: IrreversibleAction[] = [];
  for (const action of asked) {
    if (!KNOWN_IRREVERSIBLE.has(action) || seen.has(action)) continue;
    if (wanted && !wanted.has(action)) continue;
    seen.add(action);
    out.push(action);
  }
  return out;
}

/** The grant the wall enforces, or undefined when the owner's choice leaves the panel no mail at all. */
export function grantFor(
  manifest: PanelManifest,
  choice: OwnerChoice = {},
): PanelGrant | undefined {
  const mail = narrowMail(manifest.mail, choice.mail);
  if (!mail) return undefined;
  const depth = manifest.depth === 'fullText' && choice.depth !== 'record' ? 'fullText' : 'record';
  const irreversible = narrowIrreversible(manifest.irreversible, choice.irreversible);
  return { mail, depth, irreversible };
}

export function sectionGranted(grant: PanelGrant, section: string): boolean {
  if (typeof section !== 'string' || section.length === 0) return false;
  return grant.mail === 'all' || grant.mail.includes(section);
}

export function irreversibleGranted(grant: PanelGrant, op: string): boolean {
  if (!KNOWN_IRREVERSIBLE.has(op)) return false;
  return grant.irreversible.some(action => action === op);
}
