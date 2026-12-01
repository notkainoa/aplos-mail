/**
 * The default reader panel on a fake core (development only; the panel host and Paper kit aren't on next yet, so a
 * MessageChannel, fakeHost and fakeKit stand in). Vite serves it at
 * `/src/renderer/screens/reader/panel/preview/index.html?conversation=conv-brief|conv-line|conv-full&theme=light|dark
 * &why=1&refuse=1`. After `open`, the core's MailFrame draws the made-up email under the panel's column.
 */
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../ui/styles.css';
import '../../reader.css';
import '../readerPanel.css';
import { MailFrameView } from '../../../../mailframe/MailFrameView';
import { Pane } from '../../../../ui/surfaces';
import { createFakeHost } from '../fakeHost';
import { createFakeKit } from '../fakeKit';
import { RECORDS } from '../fixtures';
import { KitContext } from '../KitPart';
import { ReaderPanel } from '../ReaderPanel';
import { chordTextOf } from '../readerKeys';
import { connectReaderPanel, conversationOf, type ReaderPanelClient } from '../readerPanelClient';
import { EMPTY_READER, type ReaderState } from '../readerPanelModel';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const conversationId = conversationOf(window.location.search) ?? 'conv-brief';

const BODY = `<p>Hi there,</p><p>Here are the details we have so far. Reply to this email if anything looks wrong.</p>
<p>Thanks,<br>The team at example.example</p>`;

const kit = createFakeKit();

function usePanel() {
  const [state, setState] = useState<ReaderState>(EMPTY_READER.state);
  const [opened, setOpened] = useState<string | null>(null);
  const [client, setClient] = useState<ReaderPanelClient | null>(null);
  useEffect(() => {
    const channel = new MessageChannel();
    createFakeHost(channel.port1, {
      records: RECORDS,
      onOpen: setOpened,
      refuse: () => (params.get('refuse') ? 'Couldn’t save that. You’re offline.' : null),
    });
    const panel = connectReaderPanel(channel.port2, { conversationId, onState: setState });
    setClient(panel);
    return () => {
      panel.destroy();
      channel.port1.close();
    };
  }, []);
  useEffect(() => {
    if (!client) return;
    const onKey = (event: KeyboardEvent) => {
      const chord = chordTextOf(event);
      if (chord && client.press(chord)) event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [client]);
  return { state, opened, client };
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
