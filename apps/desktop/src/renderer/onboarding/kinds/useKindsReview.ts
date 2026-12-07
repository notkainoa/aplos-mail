/**
 * The kinds review's state for the first-sync screen: once your newest mail is in it loads the kinds (from Home's
 * records in the app, a fake panel host in tests), applies each key at once and writes the choice as a settings block
 * behind it. A refused write keeps the review where it is and shows Try again; the review never blocks Esc.
 */
import { useEffect, useRef, useState } from 'react';
import {
  promosWrites,
  treatmentWrite,
  type SettingsBlockWrite,
  type SettingsBlockWriter,
} from './blocks';
import {
  currentKind,
  pickOf,
  reviewReduce,
  startReview,
  type ReviewKind,
  type ReviewState,
} from './kinds.model';
import { loadSettled } from './records';

export interface KindsPorts {
  /** The kinds to review at `now`, or `null` when the core refused the read: then the review does not show. */
  readonly load: (now: number) => Promise<ReviewKind[] | null>;
  readonly writer: SettingsBlockWriter;
  /** Home's sections in order, as the last load read them: Show promos places Promos in it. */
  readonly order?: () => readonly string[];
}

interface FailedSave {
  readonly writes: readonly SettingsBlockWrite[];
  readonly finishAfter: boolean;
}

export interface KindsReviewApi {
  /** `null` while loading, without ports, or when the core refused the read. */
  readonly state: ReviewState | null;
  readonly failed: boolean;
  keep(): void;
  change(): void;
  more(): void;
  promos(show: boolean): void;
  retry(): void;
  /** The kinds are still being read (`loadSettled` may read again for a while): Aplos must not open by itself yet. */
  readonly loading: boolean;
}

export function useKindsReview(
  ports: KindsPorts | undefined,
  now: number,
  onFinish: () => void,
  /** Your newest mail is in: the kinds are read once, then. */
  ready = true,
): KindsReviewApi {
  const [state, setDisplayed] = useState<ReviewState | null>(null);
  // Keys read the newest state, so two presses before a render land on two kinds.
  const current = useRef<ReviewState | null>(null);
  const setState = (next: ReviewState | null) => {
    current.current = next;
    setDisplayed(next);
  };
  const [failed, setFailed] = useState<FailedSave | null>(null);
  const [loading, setLoading] = useState(false);
  const finished = useRef(false);

  useEffect(() => {
    if (!ports || !ready) return;
    let live = true;
    setLoading(true);
    void loadSettled(ports.load, now)
      .then(kinds => {
        if (live && kinds && !finished.current) setState(startReview(kinds));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // The review loads once per screen; the clock moving must not reload it.
  }, [ports, ready]);

  const finish = () => {
    finished.current = true;
    setState(null);
    onFinish();
  };

  /** Saves the files in order; the first refusal holds the review with what is left, for Try again. */
  const save = async (writes: readonly SettingsBlockWrite[], finishAfter = false) => {
    if (!ports) return;
    setFailed(null);
    for (const [at, write] of writes.entries()) {
      const result = await ports.writer
        .write(write)
        .catch(() => ({ ok: false as const, reason: 'write failed' }));
      if (!result.ok) {
        setFailed({ writes: writes.slice(at), finishAfter });
        return;
      }
    }
    if (finishAfter) finish();
  };

  return {
    state,
    failed: failed !== null,
    loading,
    keep() {
      const now = current.current;
      const kind = now ? currentKind(now) : null;
      if (!now || !kind) return;
      setState(reviewReduce(now, { type: 'keep' }));
      void save([treatmentWrite(kind.match, pickOf(now, kind), kind.facts)]);
    },
    change() {
      if (current.current) setState(reviewReduce(current.current, { type: 'change' }));
    },
    more() {
      if (current.current) setState(reviewReduce(current.current, { type: 'more' }));
    },
    promos(show) {
      void save(promosWrites(show, ports?.order?.() ?? []), true);
    },
    retry() {
      if (!failed) return;
      void save(failed.writes, failed.finishAfter);
    },
  };
}
