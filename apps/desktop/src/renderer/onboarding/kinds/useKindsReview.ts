/**
 * The kinds review's state for the first-sync screen: loads the kinds once through the panel host, applies each key at
 * once and writes the choice as a settings block behind it. A refused write keeps the review where it is and shows
 * Try again; the review never blocks Esc.
 */
import { useEffect, useRef, useState } from 'react';
import type { PanelHost } from '../firstLook/firstLook.model';
import {
  promosWrite,
  treatmentWrite,
  type SettingsBlockWrite,
  type SettingsBlockWriter,
} from './blocks';
import {
  currentKind,
  loadKinds,
  pickOf,
  reviewReduce,
  startReview,
  type ReviewState,
} from './kinds.model';

export interface KindsPorts {
  readonly host: PanelHost;
  readonly writer: SettingsBlockWriter;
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
}

export function useKindsReview(
  ports: KindsPorts | undefined,
  now: number,
  onFinish: () => void,
): KindsReviewApi {
  const [state, setDisplayed] = useState<ReviewState | null>(null);
  // Keys read the newest state, so two presses before a render land on two kinds.
  const current = useRef<ReviewState | null>(null);
  const setState = (next: ReviewState | null) => {
    current.current = next;
    setDisplayed(next);
  };
  const [failed, setFailed] = useState<SettingsBlockWrite | null>(null);
  const finished = useRef(false);

  useEffect(() => {
    if (!ports) return;
    let live = true;
    void loadKinds(ports.host, now).then(kinds => {
      if (live && kinds && !finished.current) setState(startReview(kinds));
    });
    return () => {
      live = false;
    };
    // The review loads once per screen; the clock moving must not reload it.
  }, [ports]);

  const save = (write: SettingsBlockWrite, then?: () => void) => {
    if (!ports) return;
    setFailed(null);
    void ports.writer
      .write(write)
      .catch(() => ({ ok: false as const, reason: 'write failed' }))
      .then(result => (result.ok ? then?.() : setFailed(write)));
  };

  const finish = () => {
    finished.current = true;
    setState(null);
    onFinish();
  };

  return {
    state,
    failed: failed !== null,
    keep() {
      const now = current.current;
      const kind = now ? currentKind(now) : null;
      if (!now || !kind) return;
      setState(reviewReduce(now, { type: 'keep' }));
      save(treatmentWrite(kind.match, pickOf(now, kind), kind.facts));
    },
    change() {
      if (current.current) setState(reviewReduce(current.current, { type: 'change' }));
    },
    more() {
      if (current.current) setState(reviewReduce(current.current, { type: 'more' }));
    },
    promos(show) {
      save(promosWrite(show), finish);
    },
    retry() {
      if (!failed) return;
      const promosAnswer = failed.name === 'promos';
      save(failed, promosAnswer ? finish : undefined);
    },
  };
}
