// The Home panel's entry inside its sandboxed frame. The host posts one MessagePort; everything after goes over it.
import '../../../ui/generated/tokens.css';
import './homePanel.css';
import { mountHomePanel } from './mount';

const PORT_MESSAGE = 'aplos-panel-port';

window.addEventListener('message', function onPort(event: MessageEvent) {
  if (event.source !== window.parent || event.data?.type !== PORT_MESSAGE || !event.ports[0])
    return;
  window.removeEventListener('message', onPort);
  mountHomePanel(event.ports[0], document.body);
});
