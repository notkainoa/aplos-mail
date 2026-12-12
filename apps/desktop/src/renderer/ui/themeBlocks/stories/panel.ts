// A stand-in panel: its own bundle of the Paper kit (no core code) in a sandboxed frame. It applies every `theme`
// message the core sends, so a new theme block or a light/night flip re-themes it without a reload.
import { createPaperKit, themeTokensFrom } from '../../kit/panel';
import { ROWS } from './rows';
import './stories.css';

const kit = createPaperKit(document);
const box = document.createElement('div');
box.className = 'tb__frame';
box.append(
  kit.list({
    items: ROWS,
    key: row => row.id,
    row: row => row,
    density: 'comfortable',
    focusIndex: 1,
    label: 'Panel',
  }).element,
);
const actions = document.createElement('div');
actions.className = 'tb__controls';
actions.append(
  kit.button({ label: 'Done', variant: 'primary', keyHint: { keys: ['e'] }, onPress() {} }).element,
  kit.button({ label: 'Later', variant: 'quiet', keyHint: { keys: ['h'] }, onPress() {} }).element,
);
document.getElementById('root')?.append(box, actions);

window.addEventListener('message', event => {
  const port = event.ports[0];
  if (event.data !== 'aplos-panel-port' || !port) return;
  port.onmessage = message => {
    const data = message.data as { type?: string; theme?: Parameters<typeof themeTokensFrom>[0] };
    if (data.type === 'theme' && data.theme)
      kit.applyTheme(themeTokensFrom(data.theme), document.documentElement);
  };
});
