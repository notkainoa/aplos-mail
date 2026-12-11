/**
 * The default reader panel behind the panel host's real wall (development only). The page hands itself the port the
 * way PanelFrame does, the wall answers from the host's fake core (the engine's panel calls aren't on next yet), and
 * the real Paper kit draws the buttons. The panel runs in this page, not in PanelFrame's sandboxed frame: Vite's dev
 * server won't serve modules to the frame's opaque origin, so that waits for the panel's own build and S1b. Vite serves it at
 * `/src/renderer/screens/reader/panel/preview/index.html?conversation=conv-brief|conv-line|conv-full&theme=light|dark
 * &why=1&refuse=1`. After `open`, the core's MailFrame draws the made-up email under the panel's column.
 */
import { StrictMode, useEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../ui/styles.css';
import '../../reader.css';
import '../readerPanel.css';
import { MailFrameView } from '../../../../mailframe/MailFrameView';
import { createPaperKit, themeTokensFrom } from '../../../../ui/kit/panel';
import { Pane } from '../../../../ui/surfaces';
import { PANEL_PORT_MESSAGE } from '../../../../shell/panels/frame';
import { liveTheme } from '../../../../shell/panels/theme';
import { RECORDS } from '../fixtures';
import { KitContext } from '../KitPart';
import { onPanelPort } from '../panelPort';
import { createReaderCore, wallOnPort } from '../readerCore';
import { ReaderPanel } from '../ReaderPanel';
import { chordTextOf } from '../readerKeys';
import { connectReaderPanel, type ReaderPanelClient } from '../readerPanelClient';
import { EMPTY_READER, type ReaderState } from '../readerPanelModel';

const params = new URLSearchParams(window.location.search);
const pageTheme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.dataset.theme = pageTheme;
const conversationId = params.get('conversation') ?? 'conv-brief';

const BODY = `<p>Hi there,</p><p>Here are the details we have so far. Reply to this email if anything looks wrong.</p>
<p>Thanks,<br>The team at example.example</p>`;

const kit = createPaperKit(document);

interface PreviewSnapshot {
  readonly state: ReaderState;
  readonly opened: string | null;
  readonly client: ReaderPanelClient | null;
}

let snapshot: PreviewSnapshot = { state: EMPTY_READER.state, opened: null, client: null };
const watchers = new Set<() => void>();

function update(part: Partial<PreviewSnapshot>) {
  snapshot = { ...snapshot, ...part };
  watchers.forEach(watcher => watcher());
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

/** Once per page, outside React (StrictMode's second effect run would hand over a second port). */
function boot() {
  const core = createReaderCore(RECORDS);
  core.theme = () => liveTheme();
  core.open = opened => update({ opened });
  if (params.get('refuse')) {
    // Offline: every change is refused, not just the first (the fake core's refuse map is one-shot).
    core.apply = async () => ({ ok: false, reason: 'Couldn’t save that. You’re offline.' });
  }
  const channel = new MessageChannel();
  const host = wallOnPort(channel.port1, core);
  void host.wall.show(conversationId);
  onPanelPort(window, port => {
    const client = connectReaderPanel(port, {
      onState: state => update({ state }),
      onTheme: theme => {
        kit.applyTheme(themeTokensFrom(theme));
        // The kit drops data-theme for light; this page is the core too, and its MailFrame reads the attribute.
        document.documentElement.dataset.theme = pageTheme;
      },
    });
    update({ client });
  });
  window.postMessage(PANEL_PORT_MESSAGE, '*', [channel.port2]);
}

boot();

function usePanel(): PreviewSnapshot {
  const current = useSyncExternalStore(watch, () => snapshot);
  const client = current.client;
  useEffect(() => {
    if (!client) return;
    const onKey = (event: KeyboardEvent) => {
      const chord = chordTextOf(event);
      if (chord && client.press(chord)) event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [client]);
  return current;
}

function Preview() {
  const { state, opened, client } = usePanel();
  useEffect(() => {
    if (params.get('why') && state.record && !state.whyOpen) client?.run('mail.why');
    if (params.get('refuse') && state.record && !state.refusal && !state.left)
      client?.run('mail.laneUp');
  }, [client, state]);
  const source = opened
    ? ({ kind: 'srcdoc', key: opened, html: BODY, imagePolicy: 'block' } as const)
    : null;
  return (
    <div className="rdr-frame">
      <Pane kind="main" label="Reader">
        <KitContext.Provider value={kit}>
          <ReaderPanel state={state} onCommand={command => client?.run(command)} />
        </KitContext.Provider>
        {source ? (
          <div className="rdr-mail">
            <MailFrameView source={source} onReady={() => undefined} onKey={() => false} />
          </div>
        ) : null}
      </Pane>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Preview />
  </StrictMode>,
);
