import test from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_PORT_MESSAGE } from '../../../shell/panels/frame';
import { onPanelPort, type PanelWindow, type PortEvent } from './panelPort';

function fakePage() {
  const parent = {};
  const listeners = new Set<(event: PortEvent) => void>();
  const page: PanelWindow = {
    parent,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  const post = (event: PortEvent) => [...listeners].forEach(listener => listener(event));
  return { page, parent, post, listeners };
}

test('the panel takes the port its parent hands over, once', () => {
  const { page, parent, post, listeners } = fakePage();
  const { port1, port2 } = new MessageChannel();
  const taken: MessagePort[] = [];
  onPanelPort(page, port => taken.push(port));
  post({ data: PANEL_PORT_MESSAGE, source: parent, ports: [port2] });
  post({ data: PANEL_PORT_MESSAGE, source: parent, ports: [port1] });
  assert.deepEqual(taken, [port2]);
  assert.equal(listeners.size, 0);
  port1.close();
  port2.close();
});

test('a port from anyone but the parent, or under another message, is ignored', () => {
  const { page, parent, post } = fakePage();
  const { port1, port2 } = new MessageChannel();
  const taken: MessagePort[] = [];
  onPanelPort(page, port => taken.push(port));
  post({ data: PANEL_PORT_MESSAGE, source: {}, ports: [port2] });
  post({ data: 'something else', source: parent, ports: [port2] });
  post({ data: PANEL_PORT_MESSAGE, source: parent, ports: [] });
  assert.deepEqual(taken, []);
  port1.close();
  port2.close();
});
