/**
 * Home's record calls on the renderer's `api.record` (`Record/home`, `Record/get`, `Record/correct`), and the feed
 * kept current by `subscribeRecords`: each change it names reaches the feed, which reads again only what changed.
 */
import type { DataApi, RecordsChanged } from '../../../data';
import type { HomeFeed, RecordCalls } from './homeFeed';

const isNotFound = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'notFound';

export function recordCallsFrom(record: DataApi['record']): RecordCalls {
  return {
    home: args => record.home(args),
    async get(conversationId) {
      try {
        return (await record.get({ conversationId })).record;
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    correct: fix => record.correct(fix as Parameters<DataApi['record']['correct']>[0]),
  };
}

/** Hands each records change to the feed until the return is called. */
export function followRecords(
  feed: Pick<HomeFeed, 'changed'>,
  subscribe: (listener: (changed: RecordsChanged) => void) => () => void,
): () => void {
  return subscribe(changed => feed.changed(changed));
}
