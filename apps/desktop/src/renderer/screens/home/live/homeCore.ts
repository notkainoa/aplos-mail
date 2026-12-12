/**
 * Home's core side in the running app (RETHINK Part 3 item 30): the shared `createApiCore` adapter over Home's feed.
 * Records, the home order and their changes come from the feed; Done, Later, Trash and back to Home run as
 * `Thread/act` with one toast and its own Undo; a refusal closes the toast, and the panel shows Retry on its row.
 */
import type { Density } from '@aplos/contract/panels/kit';
import type { PanelKeys, PanelRecord, PanelTheme } from '@aplos/contract/panels/protocol';
import type { ThreadAction } from '../../../data';
import type { PushedToast } from '../../../shell';
import { createApiCore, type ApiCore, type Triage } from '../../../shell/panels/api-core';
import { threadActionOf } from '../../../shell/panels/core';
import type { PanelKeyContext } from '../../../shell/panels/wall';
import { UNDO_ACTION, undated } from '../../undoOperation';
import { failurePhrase, namedToast } from '../homeRows';
import type { HomeFeed } from './homeFeed';

export interface HomeActResult {
  readonly opId: string;
  readonly receipt: Promise<unknown>;
}

export interface HomeCoreDeps {
  readonly feed: HomeFeed;
  /** `api.thread.act` on one conversation. */
  act(conversationId: string, action: ThreadAction): HomeActResult;
  push(toast: PushedToast): void;
  dismiss(id: string): void;
  /** Undo of one operation by its toast (`api.operation.undo`). */
  undo(opId: string): void;
  open(conversationId: string): void;
  key(chord: string, context?: PanelKeyContext): void;
  keys(): PanelKeys;
  theme(): PanelTheme;
  density(): Density;
  sectionLabels?(): Readonly<Record<string, string>>;
  onSectionLabels?(listener: (labels: Readonly<Record<string, string>>) => void): () => void;
}

interface HomeToast {
  readonly kind: PushedToast['kind'];
  readonly message: string;
}

/** What a change's toast says, or null for one that stays quiet (read state, labels). */
export function toastOf(action: ThreadAction): HomeToast | null {
  switch (action.type) {
    case 'done':
      return { kind: 'done', message: 'Done' };
    case 'later':
      return {
        kind: 'later',
        message: action.until === undefined ? undated('Moved to Later') : 'Moved to Later',
      };
    case 'trash':
      return { kind: 'trash', message: 'Moved to Trash' };
    case 'restore':
      return { kind: 'info', message: 'Back on Home' };
    default:
      return null;
  }
}

export function senderFields(record: PanelRecord | undefined) {
  const from = record?.headers.from;
  return { fromName: from?.name ?? from?.address ?? '', subject: record?.headers.subject ?? '' };
}

export function homeRefusal(action: Triage): string {
  const thread = threadActionOf(action);
  return thread ? `Couldn’t ${failurePhrase(thread)}.` : 'Couldn’t do that here.';
}

function runner(deps: HomeCoreDeps) {
  return (action: Triage): Promise<unknown> => {
    const thread = threadActionOf(action);
    if (!thread || !('conversationId' in action)) return Promise.reject(new Error('unsupported'));
    const { opId, receipt } = deps.act(action.conversationId, thread);
    const toast = toastOf(thread);
    if (toast === null) return receipt;
    deps.push({
      id: opId,
      kind: toast.kind,
      message: namedToast(toast.message, senderFields(deps.feed.known(action.conversationId))),
      undoable: true,
      actions: [UNDO_ACTION],
      onAction: actionId => {
        if (actionId !== UNDO_ACTION.id) return;
        deps.dismiss(opId);
        deps.undo(opId);
      },
    });
    receipt.catch(() => deps.dismiss(opId));
    return receipt;
  };
}

export function createHomeCore(deps: HomeCoreDeps): ApiCore {
  const { feed } = deps;
  const core = createApiCore({
    records: {
      record: id => feed.record(id),
      readSection: (section, after, limit) => feed.readSection(section, after, limit),
      text: async () => [],
      correct: correction => feed.correct(correction),
    },
    act: runner(deps),
    refusal: homeRefusal,
    open: deps.open,
    key: deps.key,
    keys: deps.keys,
    theme: deps.theme,
    density: deps.density,
  });
  return {
    ...core,
    onChange: listener => feed.onChange(listener),
    sections: () => feed.sections(),
    onSections: listener => feed.onSections(listener),
    ...(deps.sectionLabels ? { sectionLabels: deps.sectionLabels } : {}),
    ...(deps.onSectionLabels ? { onSectionLabels: deps.onSectionLabels } : {}),
  };
}
