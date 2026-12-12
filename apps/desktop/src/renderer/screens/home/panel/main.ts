import '../../../ui/kit/panel';
import './homePanel.css';
import type { KeyInput } from '../../../commands/types';
import { PANEL_PORT_MESSAGE } from '../../../shell/panels/frame';
import { routeKey } from './homeKeys';
import { mountHomePanel } from './mount';

const EARLY_KEYMAP = new Map<string, never>();
const queuedKeys: KeyInput[] = [];

function onEarlyKey(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' '))
    return;
  if (routeKey(EARLY_KEYMAP, event).to === 'none') return;
  queuedKeys.push({
    key: event.key,
    code: event.code,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    repeat: event.repeat,
    isComposing: event.isComposing,
  });
  event.preventDefault();
}

window.addEventListener('keydown', onEarlyKey, true);

window.addEventListener('message', function onPort(event: MessageEvent) {
  if (event.source !== window.parent || event.data !== PANEL_PORT_MESSAGE || !event.ports[0])
    return;
  window.removeEventListener('message', onPort);
  window.removeEventListener('keydown', onEarlyKey, true);
  const panel = mountHomePanel(event.ports[0], document.body);
  for (const queued of queuedKeys.splice(0)) panel.key(queued);
});
