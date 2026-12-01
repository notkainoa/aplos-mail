// Keys from the operating system, for the Esc and Cmd+K check: only a real key takes the same path
// as the owner's keyboard into an out-of-process frame. Linux uses xdotool when it is installed;
// macOS uses System Events only with SPIKE_REAL_KEYS=1, because Terminal then needs Accessibility.
import { execFileSync } from 'node:child_process';

const XDOTOOL = { escape: 'Escape', j: 'j', k: 'k' };
const XDOTOOL_MODIFIERS = { meta: 'super', control: 'ctrl' };
const MAC_KEY_CODES = { escape: 53, j: 38, k: 40 };
const MAC_MODIFIERS = { meta: 'command down', control: 'control down' };

function hasXdotool() {
  try {
    execFileSync('xdotool', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function xdotoolInput() {
  return {
    how: 'xdotool (X11 keys)',
    press(name, modifiers = []) {
      const combo = [...modifiers.map(m => XDOTOOL_MODIFIERS[m]), XDOTOOL[name]].join('+');
      execFileSync('xdotool', ['key', combo]);
    },
  };
}

function macInput() {
  return {
    how: 'System Events (macOS keys)',
    press(name, modifiers = []) {
      const using = modifiers.length
        ? ` using {${modifiers.map(m => MAC_MODIFIERS[m]).join(', ')}}`
        : '';
      const script = `tell application "System Events" to key code ${MAC_KEY_CODES[name]}${using}`;
      try {
        execFileSync('osascript', ['-e', script], { stdio: 'pipe' });
      } catch (error) {
        const hint = 'give your terminal Accessibility in System Settings → Privacy & Security';
        throw new Error(`System Events refused the key (${hint}): ${error.stderr}`);
      }
    },
  };
}

export function osInput() {
  if (process.env.SPIKE_REAL_KEYS === '0') return null;
  if (process.platform === 'linux' && process.env.DISPLAY && hasXdotool()) return xdotoolInput();
  if (process.platform === 'darwin' && process.env.SPIKE_REAL_KEYS === '1') return macInput();
  return null;
}
