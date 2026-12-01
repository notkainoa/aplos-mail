// Real key input through the DevTools protocol. webContents.sendInputEvent always targets the main
// frame's widget, so it never reaches an out-of-process frame; Input.dispatchKeyEvent goes to the
// focused widget, as a key from the keyboard does. All three versions use it, so they compare fairly.
const KEYS = {
  j: { key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74 },
  k: { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75 },
  e: { key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69 },
  escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
};
const MODIFIER_BITS = { alt: 1, control: 2, meta: 4, shift: 8 };

function modifierMask(modifiers) {
  return modifiers.reduce((mask, name) => mask | MODIFIER_BITS[name], 0);
}

export function attachInput(webContents) {
  webContents.debugger.attach('1.3');
  const send = params => {
    webContents.debugger.sendCommand('Input.dispatchKeyEvent', params).catch(() => {});
  };
  return {
    press(name, modifiers = []) {
      const base = { ...KEYS[name], modifiers: modifierMask(modifiers) };
      const typed = name.length === 1 && modifiers.length === 0;
      send({ ...base, type: typed ? 'keyDown' : 'rawKeyDown', ...(typed ? { text: name } : {}) });
      send({ ...base, type: 'keyUp' });
    },
    detach() {
      webContents.debugger.detach();
    },
  };
}

const ELECTRON_KEY_CODES = { j: 'J', k: 'K', e: 'E', escape: 'Escape' };

// webContents.sendInputEvent goes through before-input-event like a key from the keyboard, but
// only ever into the main frame's widget. Used for the Esc and Cmd+K check when no OS input exists.
export function electronInput(webContents) {
  return {
    how: 'sendInputEvent',
    press(name, modifiers = []) {
      const keyCode = ELECTRON_KEY_CODES[name];
      webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (name.length === 1 && modifiers.length === 0) {
        webContents.sendInputEvent({ type: 'char', keyCode: name, modifiers });
      }
      webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    },
  };
}
