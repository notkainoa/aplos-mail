// The live path's story: Home in its sandboxed frame behind the real wall, which reads Home's feed over a fake of the
// engine's record calls. Done and Trash leave the fake the way the engine's records would.
import '../../../../src/renderer/ui/generated/tokens.css';
import type { PanelAction } from '@aplos/contract/panels/protocol';
import { PANEL_PORT_MESSAGE } from '../../../../src/renderer/shell/panels/frame';
import { grantFor } from '../../../../src/renderer/shell/panels/grant';
import { liveTheme } from '../../../../src/renderer/shell/panels/theme';
import { createPanelWall } from '../../../../src/renderer/shell/panels/wall';
import { HOME_PANEL_MANIFEST } from '../../../../src/renderer/screens/home/panel/homePanelManifest';
import { FAKE_KEYS } from '../fakeHomeHost';
import { largeHome, sampleHome } from '../homeFixtures';
import { createHomeFeed } from '../../../../src/renderer/screens/home/live/homeFeed';
import { createFakeRecordApi } from '../../live/fakeRecordApi';
import { createLiveCore } from '../../live/liveCore';

const params = new URLSearchParams(location.search);
if (params.get('scheme') === 'night') document.documentElement.dataset.theme = 'dark';

function storyRecords() {
  const count = Number(params.get('n') ?? 0);
  if (count > 0) return largeHome(count);
  if (params.has('empty')) return [];
  return sampleHome();
}

const port = createFakeRecordApi(storyRecords());
const feed = createHomeFeed(port);
port.onFrame(changed => feed.changed(changed));

async function act(action: PanelAction) {
  if (params.has('refuse') && action.op === 'done')
    return { ok: false, reason: 'Gmail did not take it. Nothing changed.' } as const;
  if (action.op === 'done' || action.op === 'trash') port.remove(action.conversationId);
  return { ok: true } as const;
}

const core = createLiveCore(feed, {
  act,
  open: () => {},
  key: () => {},
  keys: FAKE_KEYS,
  theme: liveTheme(),
});

const channel = new MessageChannel();
const wall = createPanelWall({
  manifest: HOME_PANEL_MANIFEST,
  grant: grantFor(HOME_PANEL_MANIFEST)!,
  core,
  post: message => channel.port1.postMessage(message),
});
channel.port1.onmessage = event => void wall.receive(event.data);

const frame = document.getElementById('panel') as HTMLIFrameElement;
frame.addEventListener('load', () => {
  frame.contentWindow!.postMessage(PANEL_PORT_MESSAGE, '*', [channel.port2]);
});
frame.src = 'panel.html';
