/**
 * The first look at Home (RETHINK Part 2 and Part 5): the newest mail, already in Home's sections, each row with the
 * one plain sentence that says why it is there. It works without an AI key: the plain facts (who wrote, whether you
 * replied, what kind of mail it is) decide. The step reads through the panel protocol's `readSection`
 * (`@aplos/contract/panels/protocol`), the same read a panel makes with the record grant, so it never sees email text.
 * Pure: no React, no DOM.
 */
import {
  PANEL_PROTOCOL_VERSION,
  type CoreToPanel,
  type PanelRecord,
  type PanelToCore,
} from '@aplos/contract/panels/protocol';

/** The core side of the panel protocol, as far as the first look needs it: one request, one answer. */
export interface PanelHost {
  request(message: PanelToCore): Promise<CoreToPanel>;
}

/** What the step reads: one Home section's newest records. */
export interface FirstLookPorts {
  readSection(section: string): Promise<readonly PanelRecord[]>;
}

/** Home's top sections, in Home's order (RETHINK Part 1 item 3). */
export const FIRST_LOOK_SECTIONS = [
  { id: 'needsYou', label: 'Needs you' },
  { id: 'updates', label: 'Updates' },
  { id: 'newPeople', label: 'New people' },
  { id: 'waitingOn', label: 'Waiting on' },
] as const;

/** Rows per section: enough to see the sorting, short enough to fit the window. */
export const FIRST_LOOK_LIMIT = 3;

export const FIRST_LOOK_COPY = {
  title: 'Your Home, sorted',
  lede: 'Sorted by plain facts: who wrote, whether you replied, and what kind of mail it is. Each line says why it is there.',
  listLabel: 'Home, first look',
  loading: 'Sorting your newest mail',
  empty: 'Your first mail is on its way',
  emptyDetail: 'Home fills in as your mail arrives. Go on and learn the keys.',
  failed: 'Could not show your sorted mail',
  failedDetail: 'Nothing changed in your mail. Try again, or go on and see Home in Aplos.',
  retry: 'Try again',
} as const;

export interface FirstLookRow {
  readonly id: string;
  readonly sender: string;
  readonly subject: string;
  /** The plain sentence that says why the row is in its section. */
  readonly why: string;
  readonly unread: boolean;
  /** Epoch ms of the newest email. */
  readonly date: number;
}

export interface FirstLookGroup {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly FirstLookRow[];
}

export type FirstLookState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly groups: readonly FirstLookGroup[] }
  | { readonly phase: 'failed' };

export function senderOf(record: PanelRecord): string {
  const { name, address } = record.headers.from;
  return name ?? address ?? 'Unknown sender';
}

export function toRow(record: PanelRecord): FirstLookRow {
  return {
    id: record.conversationId,
    sender: senderOf(record),
    subject: record.headers.subject,
    why: record.why,
    unread: record.headers.unread,
    date: record.headers.date,
  };
}

/** Home's sections with what they hold; hidden records and empty sections are left out. */
export function buildGroups(
  bySection: Readonly<Record<string, readonly PanelRecord[]>>,
): FirstLookGroup[] {
  const groups: FirstLookGroup[] = [];
  for (const section of FIRST_LOOK_SECTIONS) {
    const rows = (bySection[section.id] ?? [])
      .filter(r => r.treatment !== 'hidden')
      .slice(0, FIRST_LOOK_LIMIT)
      .map(toRow);
    if (rows.length > 0) groups.push({ id: section.id, label: section.label, rows });
  }
  return groups;
}

/** Reads every first-look section; any refusal or failure is one `failed`, never a raw reason. */
export async function loadFirstLook(ports: FirstLookPorts): Promise<FirstLookState> {
  try {
    const lists = await Promise.all(FIRST_LOOK_SECTIONS.map(s => ports.readSection(s.id)));
    const bySection: Record<string, readonly PanelRecord[]> = {};
    FIRST_LOOK_SECTIONS.forEach((s, i) => {
      bySection[s.id] = lists[i] ?? [];
    });
    return { phase: 'ready', groups: buildGroups(bySection) };
  } catch {
    return { phase: 'failed' };
  }
}

let seq = 0;

/** First-look ports over a panel host: `readSection` out, `section` or `readRefused` back. */
export function hostPorts(host: PanelHost): FirstLookPorts {
  return {
    async readSection(section) {
      seq += 1;
      const req = `first-look-${seq}`;
      const answer = await host.request({
        v: PANEL_PROTOCOL_VERSION,
        type: 'readSection',
        req,
        section,
        limit: FIRST_LOOK_LIMIT,
      });
      if (answer.type === 'section' && answer.req === req) return answer.records;
      throw new Error('first look: the core did not answer the read');
    },
  };
}

/** With no panel host on the branch yet, the step shows the empty line and goes on. */
export const NO_HOST_PORTS: FirstLookPorts = {
  readSection: async () => [],
};
