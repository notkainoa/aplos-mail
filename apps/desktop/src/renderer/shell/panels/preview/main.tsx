/**
 * The panel host preview gallery (development only). Vite serves it at
 * `/apps/desktop/src/renderer/shell/panels/preview/index.html?state=<name>&theme=light|dark`; with no `state` it lists
 * every state.
 */
import { StrictMode, useEffect, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../ui/styles.css';
import '../panels.css';
import './preview.css';
import { CommandKeysProvider, KeyHintsProvider } from '../../../ui/buttons-keys';
import { registry, states } from './states';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const stateName = params.get('state');

declare global {
  interface Window {
    __previewReady?: boolean;
    __panelStates?: string[];
  }
}

function Ready({ children }: { children: JSX.Element }) {
  useEffect(() => {
    void document.fonts.ready.then(() =>
      requestAnimationFrame(() => {
        window.__previewReady = true;
      }),
    );
  }, []);
  return children;
}

function Index() {
  return (
    <div className="prev-index">
      <ul>
        {Object.entries(states).map(([name, entry]) => (
          <li key={name}>
            <a href={`?state=${encodeURIComponent(name)}&theme=light`}>{name}</a>
            {' · '}
            <a href={`?state=${encodeURIComponent(name)}&theme=dark`}>dark</a>
            {' · '}
            {entry.title}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Gallery() {
  const entry = stateName ? states[stateName] : undefined;
  if (!entry) return <Index />;
  return (
    <Ready>
      <KeyHintsProvider value={{ showKeys: 'all' }}>
        <CommandKeysProvider describe={(id, stack) => registry.describeKeys(id, stack)}>
          <div className="prev-window" data-state={stateName!}>
            <div className="prev-sidebar" />
            <main className="prev-pane">{entry.render()}</main>
          </div>
        </CommandKeysProvider>
      </KeyHintsProvider>
    </Ready>
  );
}

window.__panelStates = Object.keys(states);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
