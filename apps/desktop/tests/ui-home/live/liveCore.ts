// A stand-in for S4d's PanelCore-from-api adapter (`shell/panels/api-core.ts`, not on next yet): Home's feed for the
// records, the screen's optimistic actions for everything else. Swapped for the shared adapter once it lands.
import type { PanelAction, PanelKeys, PanelTheme } from '@aplos/contract/panels/protocol';
import type { HomeFeed } from '../../../src/renderer/screens/home/live/homeFeed';
import type { PanelAnswer, PanelCore } from '../../../src/renderer/shell/panels/wall';

export interface LiveCoreDeps {
  act(action: PanelAction): Promise<PanelAnswer>;
  open(conversationId: string): void;
  key(chord: string): void;
  readonly keys: PanelKeys;
  readonly theme: PanelTheme;
}

export function createLiveCore(feed: HomeFeed, deps: LiveCoreDeps): PanelCore {
  return {
    readSection: (section, after, limit) => feed.readSection(section, after, limit),
    record: conversationId => feed.record(conversationId),
    async text() {
      return [];
    },
    apply(_id, action) {
      if (action.op === 'correct') return feed.correct(action);
      return deps.act(action);
    },
    open: deps.open,
    key: deps.key,
    keys: () => deps.keys,
    theme: () => deps.theme,
    density: () => 'comfortable',
    onChange: listener => feed.onChange(listener),
    sections: () => feed.sections(),
    onSections: listener => feed.onSections(listener),
  };
}
