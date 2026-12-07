// A stand-in for S4d's PanelCore-from-api adapter (shell/panels/) until it lands: the wall's core over the record
// port, with the core's optimistic actions, opener and key handler passed in.
import type {
  PanelAction,
  PanelKeys,
  PanelTheme,
  RecordChange,
} from '@aplos/contract/panels/protocol';
import type { PanelAnswer, PanelCore } from '../../../src/renderer/shell/panels/wall';
import type { RecordPort } from '../../../src/renderer/screens/home/live/recordPort';

export interface LiveCoreDeps {
  readonly act: (action: Exclude<PanelAction, { op: 'correct' }>) => Promise<PanelAnswer>;
  readonly open: (conversationId: string) => void;
  readonly key: (chord: string) => void;
  readonly keys: PanelKeys;
  readonly theme: PanelTheme;
}

export function createLiveCore(port: RecordPort, deps: LiveCoreDeps): PanelCore {
  return {
    async readSection(section, after, limit) {
      const page = await port.feed.read(section, after, limit);
      return { records: [...page.records], ...(page.next ? { next: page.next } : {}) };
    },
    record: conversationId => port.record(conversationId),
    async text() {
      return [];
    },
    apply(_id, action) {
      if (action.op === 'correct') return port.correct(action);
      return deps.act(action);
    },
    open: deps.open,
    key: deps.key,
    keys: () => deps.keys,
    theme: () => deps.theme,
    density: () => 'comfortable',
    onChange(listener: (changes: RecordChange[]) => void) {
      return port.feed.watch(event => {
        if (event.changes?.length) listener([...event.changes]);
      });
    },
  };
}
