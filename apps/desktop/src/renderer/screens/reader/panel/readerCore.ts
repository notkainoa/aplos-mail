/**
 * The core side of the reader for tests and the preview: the panel host's real wall (shell/panels/wall.ts) on one end
 * of a MessageChannel, in front of the host's fake core with the reader's keys. The engine's panel calls aren't on
 * next yet, so the core behind the wall is still a fake; everything that crosses is checked by the real wall.
 */
import { PanelToCore, type PanelKeys, type PanelRecord } from '@aplos/contract/panels/protocol';
import { createFakeCore, type FakeCore } from '../../../shell/panels/fake-core';
import { grantFor } from '../../../shell/panels/grant';
import {
  createPanelWall,
  type DropReason,
  type PanelCore,
  type PanelWall,
} from '../../../shell/panels/wall';
import { READER_PANEL_MANIFEST } from './manifest';

const LIST_KEYS: readonly (readonly [string, string])[] = [
  ['j', 'list.down'],
  ['ArrowDown', 'list.down'],
  ['k', 'list.up'],
  ['ArrowUp', 'list.up'],
  ['Space', 'mail.suggested'],
  ['e', 'mail.done'],
  ['l', 'mail.later'],
  ['d', 'mail.setDate'],
  ['b', 'mail.bookmark'],
  ['u', 'mail.toggleRead'],
  ['#', 'mail.trash'],
  ['r', 'mail.reply'],
  ['shift+r', 'mail.replyAll'],
  ['f', 'mail.forward'],
  ['.', 'list.more'],
  ['i', 'mail.why'],
  ['alt+ArrowUp', 'mail.laneUp'],
  ['alt+ArrowDown', 'mail.laneDown'],
];

const READER_KEYS: readonly (readonly [string, string])[] = [
  ['ArrowRight', 'mail.done'],
  ['ArrowLeft', 'mail.later'],
  ['j', 'reader.nextThread'],
  ['k', 'reader.previousThread'],
  ['ArrowDown', 'reader.nextMessage'],
  ['ArrowUp', 'reader.previousMessage'],
  ['o', 'reader.expand'],
  ['meta+f', 'reader.find'],
];

/** The reader's bindings from DESIGN.md §8, as the core would resolve them from the keys file. */
export const READER_DEFAULT_KEYS: PanelKeys = {
  bindings: [
    ...READER_KEYS.map(([chord, command]) => ({ context: 'reader', chord, command })),
    ...LIST_KEYS.map(([chord, command]) => ({ context: 'list', chord, command })),
  ],
};

/** The host's fake core, answering with the reader's keys. */
export function createReaderCore(records: readonly PanelRecord[]): FakeCore {
  const core = createFakeCore([...records]);
  core.keys = () => READER_DEFAULT_KEYS;
  return core;
}

/** The core's end of the channel (a MessagePort, or a stand-in with the same calls). */
export interface CorePort {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  start?(): void;
}

export interface ReaderWall {
  readonly wall: PanelWall;
  /** Every message from the panel that the contract accepts, in order. */
  readonly received: PanelToCore[];
  /** Why the wall dropped a message; empty while the panel keeps to the contract. */
  readonly dropped: DropReason[];
  close(): void;
}

/** The real wall serving the reader on `port`, with the grant its manifest asks for. */
export function wallOnPort(port: CorePort, core: PanelCore): ReaderWall {
  const grant = grantFor(READER_PANEL_MANIFEST);
  if (!grant) throw new Error('The reader manifest asks for no mail.');
  const received: PanelToCore[] = [];
  const dropped: DropReason[] = [];
  const wall = createPanelWall({
    manifest: READER_PANEL_MANIFEST,
    grant,
    core,
    post: message => port.postMessage(message),
    onDrop: reason => dropped.push(reason),
  });
  const listener = (event: { data: unknown }) => {
    const parsed = PanelToCore.safeParse(event.data);
    if (parsed.success) received.push(parsed.data);
    void wall.receive(event.data);
  };
  port.addEventListener('message', listener);
  port.start?.();
  return {
    wall,
    received,
    dropped,
    close() {
      wall.close();
      port.removeEventListener('message', listener);
    },
  };
}
