// Home as a panel (lane ui-home): talks to the core only through packages/contract/src/panels/protocol.ts.
export { HOME_PANEL_MANIFEST } from './homePanelManifest';
export { HOME_SECTIONS } from './homeSections';
export {
  createHomePanel,
  type HomePanel,
  type HomeView,
  type HomeViewState,
  type PanelPort,
} from './homePanel';
export { createHomeDom } from './homeView';
export { mountHomePanel, messagePort } from './mount';
