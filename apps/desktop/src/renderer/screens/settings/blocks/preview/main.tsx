/**
 * The Settings → Blocks preview gallery (development only). Vite serves it at
 * `/src/renderer/screens/settings/blocks/preview/index.html?state=<name>&theme=light|dark`; with no `state` it lists
 * every state. The page sits in Settings' content column; the nav column is left empty because the Blocks section is
 * not wired into Settings' nav yet. `shoot.mjs` drives it headlessly.
 */
import { StrictMode, useEffect, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../ui/styles.css';
import '../../settings.css';
import { Pane } from '../../../../ui/surfaces';
import { PreviewBlocks, STATES } from './states';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const stateName = params.get('state');

function Ready({ children }: { children: JSX.Element }) {
  useEffect(() => {
    void document.fonts.ready.then(() => {
      requestAnimationFrame(() => {
        document.documentElement.dataset.previewReady = 'true';
      });
    });
  }, []);
  return children;
}

function Index() {
  return (
    <div className="set-index">
      <ul>
        {Object.entries(STATES).map(([name, s]) => (
          <li key={name}>
            <a href={`?state=${encodeURIComponent(name)}&theme=light`}>{name}</a>
            {' · '}
            <a href={`?state=${encodeURIComponent(name)}&theme=dark`}>dark</a>
            {' · '}
            {s.title}
          </li>
        ))}
      </ul>
    </div>
  );
}

const noop = () => {};

function Gallery() {
  const spec = stateName ? STATES[stateName] : undefined;
  if (!spec)
    return (
      <Ready>
        <Index />
      </Ready>
    );
  return (
    <Ready>
      <div className="set-frame" data-state={stateName ?? undefined}>
        <div className="set-frame__side" aria-hidden="true" />
        <Pane
          kind="main"
          label="Settings"
          header={{
            ask: { pressed: false, scope: 'mail', onPress: noop },
            today: { pressed: false, onPress: noop },
          }}
        >
          <div className="settings-screen" data-section="blocks">
            <div className="settings-layout">
              <div className="settings-nav" aria-hidden="true" />
              <div className="settings-content" role="region" aria-label="Blocks">
                <PreviewBlocks spec={spec} />
              </div>
            </div>
          </div>
        </Pane>
      </div>
    </Ready>
  );
}

(window as unknown as { __blockStates?: readonly string[] }).__blockStates = Object.keys(STATES);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Gallery />
    </StrictMode>,
  );
}
