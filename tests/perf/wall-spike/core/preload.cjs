// Wall spike preload, shared by the window and the separate view. It exposes nothing to the
// page: it only hands the page the one MessagePort that connects it to the core.
/* eslint-disable @typescript-eslint/no-require-imports -- sandboxed preloads are CommonJS */
const { ipcRenderer } = require('electron');
/* eslint-enable @typescript-eslint/no-require-imports */

ipcRenderer.on('wall-port', event => {
  window.postMessage('wall-port', '*', event.ports);
});
