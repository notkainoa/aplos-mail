/**
 * One code panel behind the wall: its page in a sandboxed frame on its own origin, one MessagePort to the core, and
 * the core's reserved chords relayed from main. The frame sits in an isolated stacking context, so the core's
 * palette, toasts and Undo line (portals at --z-toast and up) always draw above it.
 */
import { useEffect, useRef, type JSX } from 'react';
import type { PanelManifest } from '@aplos/contract/panels/manifest';
import type { PanelGrant } from '@aplos/contract/panels/protocol';
import { PANEL_PORT_MESSAGE, PANEL_SANDBOX, panelUrl } from './frame';
import { replayCoreChord, type PanelChordSubscribe, bridgeChords } from './keys';
import { createPanelWall, type DropReason, type PanelCore, type PanelWall } from './wall';
import { panelGone, panelGreeted } from './open';

export interface PanelFrameProps {
  readonly manifest: PanelManifest;
  readonly grant: PanelGrant;
  readonly core: PanelCore;
  /** The conversation to show; a new one goes to the same frame as `show`, with no reload (J / K). */
  readonly conversationId?: string;
  /** Default: the live panel origin. The preview passes a stand-in page. */
  readonly src?: string;
  /** The preview's stand-in page, in place of `src`. */
  readonly srcDoc?: string;
  /** Main's relay of Esc / ⌘K caught over the frame; null in the browser preview. */
  readonly subscribeChords?: PanelChordSubscribe | null;
  readonly onWall?: (wall: PanelWall | null) => void;
  readonly onGreeted?: () => void;
  readonly onDrop?: (reason: DropReason) => void;
}

/** Hands the frame its port on every load (a reload gets a fresh wall) and closes the old one. */
function connect(frame: HTMLIFrameElement, props: PanelFrameProps): () => void {
  let current: { wall: PanelWall; port: MessagePort } | undefined;
  function disconnect() {
    if (!current) return;
    current.wall.close();
    current.port.close();
    panelGone(props.manifest.name, current.wall);
    current = undefined;
    props.onWall?.(null);
  }
  function onLoad() {
    disconnect();
    const target = frame.contentWindow;
    if (!target) return;
    const channel = new MessageChannel();
    const port = channel.port1;
    const wall: PanelWall = createPanelWall({
      ...props,
      post: message => port.postMessage(message),
      onGreeted: () => {
        panelGreeted(props.manifest.name, wall);
        props.onGreeted?.();
      },
    });
    port.onmessage = event => void wall.receive(event.data);
    port.onmessageerror = () => props.onDrop?.('invalid');
    current = { wall, port };
    // The frame's origin is opaque (sandboxed without allow-same-origin), so '*' is the only target that reaches it;
    // main's navigation lock keeps anything but the panel's own page out of this frame.
    target.postMessage(PANEL_PORT_MESSAGE, '*', [channel.port2]);
    props.onWall?.(wall);
  }
  frame.addEventListener('load', onLoad);
  return () => {
    frame.removeEventListener('load', onLoad);
    disconnect();
  };
}

export function PanelFrame(props: PanelFrameProps): JSX.Element | null {
  const frame = useRef<HTMLIFrameElement>(null);
  const wall = useRef<PanelWall | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const { manifest, grant, core, subscribeChords, conversationId } = props;
  const srcDoc = props.srcDoc;
  const src = srcDoc === undefined ? (props.src ?? panelUrl(manifest.name)) : undefined;
  useEffect(() => {
    const node = frame.current;
    if (!node) return undefined;
    const onWall = (next: PanelWall | null) => {
      wall.current = next;
      const shown = latest.current.conversationId;
      if (next && shown !== undefined) void next.show(shown);
      latest.current.onWall?.(next);
    };
    const onGreeted = () => latest.current.onGreeted?.();
    return connect(node, { ...latest.current, manifest, grant, core, onWall, onGreeted });
  }, [manifest, grant, core, src, srcDoc]);
  useEffect(() => {
    if (conversationId !== undefined) void wall.current?.show(conversationId);
  }, [conversationId]);
  // Light / night changes on the core's root (the Theme setting or the system appearance) reach the panel live.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => wall.current?.theme(latest.current.core.theme()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const subscribe = subscribeChords === undefined ? bridgeChords() : subscribeChords;
    return subscribe?.(chord => replayCoreChord(chord));
  }, [subscribeChords]);
  if (!src && srcDoc === undefined) return null;
  return (
    <div className="panel-host" data-panel={manifest.name}>
      <iframe
        ref={frame}
        className="panel-frame"
        title={manifest.title}
        src={src}
        srcDoc={srcDoc}
        sandbox={PANEL_SANDBOX}
        referrerPolicy="no-referrer"
        allow=""
      />
    </div>
  );
}
