// Joins Home to the fake host in one process. Messages queue both ways, as a real MessagePort would deliver them
// later; `flush` runs them.
import type { CoreToPanel } from '@aplos/contract/panels/protocol';
import type { PanelPort } from '../../../src/renderer/screens/home/panel/homePanel';
import { createFakeHomeHost, type FakeHomeHost, type FakeHomeHostOptions } from './fakeHomeHost';

export interface FakeLink {
  readonly port: PanelPort;
  readonly host: FakeHomeHost;
  flush(): void;
}

export function linkFakeHost(options: FakeHomeHostOptions): FakeLink {
  const toCore: unknown[] = [];
  const toPanel: CoreToPanel[] = [];
  let handler: ((message: unknown) => void) | null = null;
  const host = createFakeHomeHost(options, message => toPanel.push(structuredClone(message)));
  const port: PanelPort = {
    post: message => toCore.push(structuredClone(message)),
    listen: next => {
      handler = next;
    },
  };
  function flush(): void {
    while (toCore.length > 0 || toPanel.length > 0) {
      const core = toCore.shift();
      if (core !== undefined) host.receive(core);
      const panel = toPanel.shift();
      if (panel !== undefined) handler?.(panel);
    }
  }
  return { port, host, flush };
}
