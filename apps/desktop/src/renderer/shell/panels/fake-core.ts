/**
 * A small fake core for the wall's tests and the preview, until the engine's panel calls land: made-up records in
 * two sections, an `apply` that refuses whatever `refuse` names, and a change feed the caller drives.
 */
import type {
  PanelAction,
  PanelKeys,
  PanelRecord,
  PanelTheme,
  RecordChange,
} from '@aplos/contract/panels/protocol';
import { panelTheme } from './theme';
import type { PanelAnswer, PanelCore, PanelDraftScope } from './wall';

export interface FakeCore extends PanelCore {
  readonly applied: { id: string; action: PanelAction }[];
  readonly opened: string[];
  readonly keysHanded: string[];
  /** Conversation ids whose next change the engine refuses once, with the reason. */
  readonly refuse: Map<string, string>;
  /** Drafts known to the fake core, with their ownership and optional conversation scope. */
  readonly drafts: Map<string, PanelDraftScope>;
  emit(changes: RecordChange[]): void;
}

export function fakeRecord(
  conversationId: string,
  section: string,
  extra: Partial<PanelRecord> = {},
): PanelRecord {
  return {
    conversationId,
    accountId: 'acc-1',
    decidedFrom: `${conversationId}-m1`,
    job: 'read',
    section,
    treatment: 'line',
    short: `A short version of ${conversationId}.`,
    why: 'From a list you read.',
    sure: true,
    decidedBy: 'facts',
    decidedAt: 1_700_000_000_000,
    headers: {
      from: { name: 'Ada Example', address: 'ada@example.test' },
      subject: `Subject ${conversationId}`,
      date: 1_700_000_000_000,
      unread: true,
      messageCount: 1,
    },
    ...extra,
  };
}

export const FAKE_KEYS: PanelKeys = {
  bindings: [
    { context: 'list', chord: 'j', command: 'next' },
    { context: 'list', chord: 'k', command: 'previous' },
    { context: 'list', chord: 'e', command: 'done' },
  ],
};

export const FAKE_THEME: PanelTheme = panelTheme('light', token => `var(${token})`);

export function createFakeCore(records: PanelRecord[]): FakeCore {
  const listeners = new Set<(changes: RecordChange[]) => void>();
  const core: FakeCore = {
    applied: [],
    opened: [],
    keysHanded: [],
    refuse: new Map(),
    drafts: new Map(),
    async readSection(section, _after, limit) {
      return { records: records.filter(record => record.section === section).slice(0, limit) };
    },
    async record(conversationId) {
      return records.find(record => record.conversationId === conversationId);
    },
    async draftScope(draftId) {
      return core.drafts.get(draftId);
    },
    async text(conversationId) {
      return [
        {
          messageId: `${conversationId}-m1`,
          from: { address: 'ada@example.test' },
          date: 1,
          text: 'Made-up text.',
        },
      ];
    },
    async apply(id, action): Promise<PanelAnswer> {
      core.applied.push({ id, action });
      const target =
        'conversationId' in action
          ? action.conversationId
          : 'draftId' in action
            ? action.draftId
            : action.offer.name;
      const reason = core.refuse.get(target);
      core.refuse.delete(target);
      return reason ? { ok: false, reason } : { ok: true };
    },
    open(conversationId) {
      core.opened.push(conversationId);
    },
    key(chord) {
      core.keysHanded.push(chord);
    },
    keys: () => FAKE_KEYS,
    theme: () => FAKE_THEME,
    density: () => 'comfortable',
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(changes) {
      for (const listener of listeners) listener(changes);
    },
  };
  return core;
}
