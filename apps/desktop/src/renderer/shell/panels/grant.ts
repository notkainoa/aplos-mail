/**
 * The owner's grant for one panel (RETHINK Part 3 item 14): which mail it may see (all, or named sections) and how
 * deep (the record, or the full text too). The wall answers only inside it; it is never more than the manifest asked.
 */
import type { PanelManifest, PanelMail } from '@aplos/contract/panels/manifest';
import type { PanelGrant } from '@aplos/contract/panels/protocol';

/** What the owner chose when adding the panel; anything left out takes the manifest's ask. */
export type OwnerChoice = Partial<PanelGrant>;

function narrowMail(asked: PanelMail, chosen: PanelMail | undefined): PanelMail | undefined {
  if (!chosen) return asked;
  if (asked === 'all') return chosen;
  if (chosen === 'all') return asked;
  const both = asked.filter(section => chosen.includes(section));
  return both.length > 0 ? both : undefined;
}

/** The grant the wall enforces, or undefined when the owner's choice leaves the panel no mail at all. */
export function grantFor(
  manifest: PanelManifest,
  choice: OwnerChoice = {},
): PanelGrant | undefined {
  const mail = narrowMail(manifest.mail, choice.mail);
  if (!mail) return undefined;
  const depth = manifest.depth === 'fullText' && choice.depth !== 'record' ? 'fullText' : 'record';
  const chosen = choice.irreversible ?? manifest.irreversible;
  const irreversible = manifest.irreversible.filter(action => chosen.includes(action));
  return { mail, depth, irreversible };
}

export function sectionGranted(grant: PanelGrant, section: string): boolean {
  return grant.mail === 'all' || grant.mail.includes(section);
}
