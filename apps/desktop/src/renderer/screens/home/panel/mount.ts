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
  const target: EventTarget = root === root.ownerDocument.body ? root.ownerDocument : root;
  target.addEventListener('keydown', event => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.defaultPrevented) return;
    if (
      keyEvent.target instanceof HTMLButtonElement &&
      (keyEvent.key === 'Enter' || keyEvent.key === ' ')
    )
      return;
    if (panel.key(keyEvent)) keyEvent.preventDefault();
  });
  const focusScroller = () => {
    const active = root.ownerDocument.activeElement;
    if (
      !active ||
      active === root.ownerDocument.body ||
      active === root.ownerDocument.documentElement
    ) {
      root.querySelector<HTMLElement>('.hp-scroll')?.focus({ preventScroll: true });
    }
  };
  const win = root.ownerDocument.defaultView;
  if (win && win.top !== win) win.addEventListener('focus', focusScroller);
  else focusScroller();
  return panel;
}
