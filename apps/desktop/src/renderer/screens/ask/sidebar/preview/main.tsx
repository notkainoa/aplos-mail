/**
 * The sidebar agent's preview gallery (development only; DESIGN §12.5). Vite serves it at
 * `/src/renderer/screens/ask/sidebar/preview/index.html?state=<name>&theme=light|dark&w=1440|1100`; with no `state`
 * it lists every state. Same window as the Ask gallery: the shell's grey, the white main pane and the dock.
 */
import { StrictMode, useEffect, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../ui/styles.css';
import '../../ask-screen.css';
import '../sidebar.css';
import { states, type StateEntry } from './states';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const stateName = params.get('state');
const narrow = params.get('w') === '1100' || undefined;

function Ready({ children }: { children: JSX.Element }) {
  useEffect(() => {
    void document.fonts.ready.then(() =>
      requestAnimationFrame(() => {
        document.documentElement.dataset.previewReady = 'true';
      }),
    );
  }, []);
  return children;
}

function Window({ entry, name }: { entry: StateEntry; name: string }) {
  return (
    <div className="prev-window" data-state={name} data-narrow={narrow}>
      <div className="prev-sidebar" />
      <div className="prev-panes">
        <main className="prev-pane" />
        <div className="ask-screen">{entry.render()}</div>
      </div>
    </div>
  );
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
  return (
    <Ready>{entry && stateName ? <Window entry={entry} name={stateName} /> : <Index />}</Ready>
  );
}

(window as unknown as { __askStates?: string[] }).__askStates = Object.keys(states);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
