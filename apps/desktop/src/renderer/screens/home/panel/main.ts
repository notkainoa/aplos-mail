import '../../../ui/kit/panel';
import './homePanel.css';
import { PANEL_PORT_MESSAGE } from '../../../shell/panels/frame';
import { mountHomePanel } from './mount';

window.addEventListener('message', function onPort(event: MessageEvent) {
  if (event.source !== window.parent || event.data !== PANEL_PORT_MESSAGE || !event.ports[0])
    return;
  window.removeEventListener('message', onPort);
  mountHomePanel(event.ports[0], document.body);
});
