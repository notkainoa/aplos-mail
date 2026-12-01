// The core side of the wall: it holds the data, confirms or refuses the panel's changes, and
// catches Esc and Cmd+K before any page sees them.
import { makeConversations, toPanelRow } from './data.mjs';

const REFUSAL = "Couldn't mark Done.";

function isCoreKey(input) {
  if (input.type !== 'keyDown') return false;
  const k = input.key.toLowerCase() === 'k' && (input.meta || input.control);
  return input.key === 'Escape' || k;
}

export function catchCoreKeys(webContents, core) {
  const listener = (event, input) => {
    if (!isCoreKey(input)) return;
    event.preventDefault();
    core.caught.push(input.key === 'Escape' ? 'Escape' : 'Mod+K');
  };
  webContents.on('before-input-event', listener);
  return () => webContents.off('before-input-event', listener);
}

function waiter() {
  const waiting = new Map();
  return {
    wait(type) {
      return new Promise(resolve => waiting.set(type, resolve));
    },
    settle(type, value) {
      waiting.get(type)?.(value);
      waiting.delete(type);
    },
  };
}

function onChange(core, message) {
  const conversation = core.byId.get(message.id);
  const refuse = core.refuseNext > 0 || !conversation || conversation.done;
  if (refuse) {
    core.refuseNext = Math.max(0, core.refuseNext - 1);
    core.port.postMessage({ type: 'confirm', seq: message.seq, ok: false, error: REFUSAL });
    return;
  }
  conversation.done = true;
  core.port.postMessage({ type: 'confirm', seq: message.seq, ok: true });
}

export function createCore(port, keys, count) {
  const conversations = makeConversations(count);
  const core = {
    port,
    byId: new Map(conversations.map(conversation => [conversation.id, conversation])),
    caught: [],
    refuseNext: 0,
    replies: waiter(),
  };
  port.on('message', ({ data }) => {
    if (data.type === 'hello')
      port.postMessage({ type: 'init', keys, rows: conversations.map(toPanelRow) });
    else if (data.type === 'change') onChange(core, data);
    else core.replies.settle(data.type, data);
  });
  port.start();
  return core;
}

export function ask(core, type, reply, extra = {}) {
  const answer = core.replies.wait(reply);
  core.port.postMessage({ type, ...extra });
  return answer;
}
