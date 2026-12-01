// Frame shell: the core's page around the sandboxed frame. It passes the core's port into the
// frame once and then stays out of the way; it never sees the panel's keys or changes.
const frame = document.getElementById('panel');
let frameLoaded = false;
let pendingPort = null;

function handOver() {
  if (!frameLoaded || !pendingPort) return;
  frame.contentWindow.postMessage('wall-port', '*', [pendingPort]);
  pendingPort = null;
  frame.focus();
}

frame.addEventListener('load', () => {
  frameLoaded = true;
  handOver();
});

window.addEventListener('message', event => {
  if (event.source !== window || event.data !== 'wall-port') return;
  pendingPort = event.ports[0];
  handOver();
});
