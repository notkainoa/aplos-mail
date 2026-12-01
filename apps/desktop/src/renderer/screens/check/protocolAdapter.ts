import {
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  PanelToCore,
  type PanelAction,
  type PanelGrant,
  type PanelKeys,
  type PanelRecord,
  type PanelTheme,
  type RecordChange,
} from '@aplos/contract/panels/protocol';
import type { Density } from '@aplos/contract/panels/kit';
import { CHECK_PANEL_MANIFEST } from './manifest';
import type { CheckCorrection } from './ports';

/**
 * Minimal MessagePort-like transport between the panel and the core across the sandboxed frame wall
 * (tests/perf/wall-spike/RESULT.md).
 */
export interface PanelTransport {
  send(message: PanelToCore): void;
  onMessage(listener: (message: CoreToPanel) => void): () => void;
}

export interface PanelSessionEvents {
  onInit?(init: {
    readonly grant: PanelGrant;
    readonly keys: PanelKeys;
    readonly theme: PanelTheme;
    readonly density: Density;
  }): void;
  onConfirmed?(opId: string): void;
  onRefused?(opId: string, reason: string): void;
  onChanged?(changes: readonly RecordChange[]): void;
  onCommand?(command: string): void;
  onKeys?(keys: PanelKeys): void;
  onTheme?(theme: PanelTheme): void;
}

interface PendingRead {
  resolve: (records: readonly PanelRecord[]) => void;
  reject: (error: Error) => void;
}

/** Converts a Check my work one-key correction into the panel contract's `PanelAction`. */
export function correctionToPanelAction(
  conversationId: string,
  correction: CheckCorrection,
): PanelAction {
  if (correction.kind === 'showOnHome') {
    return {
      op: 'correct',
      conversationId,
      section: correction.section,
      treatment: correction.treatment,
    };
  }
  if (correction.kind === 'showFull') {
    return {
      op: 'correct',
      conversationId,
      treatment: correction.treatment,
    };
  }
  return { op: 'done', conversationId };
}

/**
 * Panel-side client for `@aplos/contract/panels/protocol`. Validates outgoing and incoming messages with the
 * contract's zod schemas, tracks section read requests, proposes actions with stable `OpId`s for Retry, and forwards
 * unbound keys to the core.
 */
export interface CheckProtocolClient {
  start(): void;
  readSection(section: string, limit?: number): Promise<readonly PanelRecord[]>;
  propose(opId: string, action: PanelAction): void;
  open(conversationId: string): void;
  forwardKey(chord: string): void;
  dispose(): void;
}

export function createCheckProtocolClient(
  transport: PanelTransport,
  events: PanelSessionEvents = {},
): CheckProtocolClient {
  let reqSeq = 0;
  const pendingReads = new Map<string, PendingRead>();

  const sendValidated = (message: PanelToCore) => {
    transport.send(PanelToCore.parse(message));
  };

  const handleMessage = (raw: CoreToPanel) => {
    const message = CoreToPanel.parse(raw);
    if (message.type === 'init') {
      events.onInit?.({
        grant: message.grant,
        keys: message.keys,
        theme: message.theme,
        density: message.density as Density,
      });
      return;
    }
    if (message.type === 'section') {
      const pending = pendingReads.get(message.req);
      if (pending) {
        pendingReads.delete(message.req);
        pending.resolve(message.records);
      }
      return;
    }
    if (message.type === 'readRefused') {
      const pending = pendingReads.get(message.req);
      if (pending) {
        pendingReads.delete(message.req);
        pending.reject(new Error(message.reason));
      }
      return;
    }
    if (message.type === 'confirmed') {
      events.onConfirmed?.(message.id);
      return;
    }
    if (message.type === 'refused') {
      events.onRefused?.(message.id, message.reason);
      return;
    }
    if (message.type === 'changed') {
      events.onChanged?.(message.changes);
      return;
    }
    if (message.type === 'command') {
      events.onCommand?.(message.command);
      return;
    }
    if (message.type === 'keys') {
      events.onKeys?.(message.keys);
      return;
    }
    if (message.type === 'theme') {
      events.onTheme?.(message.theme);
    }
  };

  const unsubscribe = transport.onMessage(handleMessage);

  return {
    start() {
      sendValidated({
        v: PANEL_PROTOCOL_VERSION,
        type: 'hello',
        panel: CHECK_PANEL_MANIFEST.name,
      });
    },
    readSection(section: string, limit = 100) {
      const req = `req-${++reqSeq}`;
      return new Promise<readonly PanelRecord[]>((resolve, reject) => {
        pendingReads.set(req, { resolve, reject });
        sendValidated({
          v: PANEL_PROTOCOL_VERSION,
          type: 'readSection',
          req,
          section,
          limit,
        });
      });
    },
    propose(opId: string, action: PanelAction) {
      sendValidated({
        v: PANEL_PROTOCOL_VERSION,
        type: 'propose',
        id: opId,
        action,
      });
    },
    open(conversationId: string) {
      sendValidated({
        v: PANEL_PROTOCOL_VERSION,
        type: 'open',
        conversationId,
      });
    },
    forwardKey(chord: string) {
      sendValidated({
        v: PANEL_PROTOCOL_VERSION,
        type: 'key',
        chord,
      });
    },
    dispose() {
      unsubscribe();
      for (const pending of pendingReads.values()) {
        pending.reject(new Error('Panel closed.'));
      }
      pendingReads.clear();
    },
  };
}
