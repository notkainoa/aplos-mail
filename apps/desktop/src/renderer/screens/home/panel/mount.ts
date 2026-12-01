import { createHomePanel, type HomePanel, type PanelPort } from './homePanel';
import { createPaperKit } from '../../../ui/kit';
import { createHomeDom } from './homeView';

/** The protocol over a MessagePort. */
export function messagePort(port: MessagePort): PanelPort {
  return {
    post: message => port.postMessage(message),
    listen: handler => {
      port.onmessage = event => handler(event.data);
      port.start();
    },
  };
}

/** Starts Home on `port`, drawing into `root` with the Paper kit; keys land here before the core sees anything but Esc and ⌘K. */
export function mountHomePanel(port: MessagePort, root: HTMLElement): HomePanel {
  const dom = createHomeDom(root, createPaperKit(root.ownerDocument));
  const panel = createHomePanel(messagePort(port), dom);
  dom.attach(panel);
  root.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' '))
      return;
    if (panel.key(event)) event.preventDefault();
  });
  root.querySelector<HTMLElement>('.hp-scroll')?.focus();
  return panel;
}
