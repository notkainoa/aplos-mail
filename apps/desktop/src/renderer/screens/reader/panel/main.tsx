/**
 * The reader panel's page inside its sandboxed frame (`aplos-panel://reader/index.html`, served by main from
 * `dist/panels/reader/`). The host posts one MessagePort; everything after goes over it. Nothing here comes from the
 * core but the contract: the kit draws the buttons, and the email itself stays in the core's safe frame.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../ui/kit/panel';
import './readerPanel.css';
import { createPaperKit, themeTokensFrom } from '../../../ui/kit/panel';
import { KitContext } from './KitPart';
import { onPanelPort } from './panelPort';
import { ReaderPanel } from './ReaderPanel';
import { chordTextOf } from './readerKeys';
import { connectReaderPanel, conversationOf, type ReaderPanelClient } from './readerPanelClient';
import type { ReaderState } from './readerPanelModel';

function listenForKeys(client: ReaderPanelClient) {
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    const chord = chordTextOf(event);
    if (chord && client.press(chord)) event.preventDefault();
  });
}

function mount(port: MessagePort) {
  const kit = createPaperKit(document);
  const root = createRoot(document.getElementById('root') as HTMLElement);
  let client: ReaderPanelClient | null = null;
  const draw = (state: ReaderState) => {
    if (!client) return;
    root.render(
      <StrictMode>
        <KitContext.Provider value={kit}>
          <ReaderPanel state={state} onCommand={command => client?.run(command)} />
        </KitContext.Provider>
      </StrictMode>,
    );
  };
  client = connectReaderPanel(port, {
    conversationId: conversationOf(window.location.search) ?? '',
    onState: draw,
    onTheme: theme => kit.applyTheme(themeTokensFrom(theme)),
  });
  listenForKeys(client);
}

onPanelPort(window, mount);
