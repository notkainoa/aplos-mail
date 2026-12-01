/**
 * Esc and ⌘K belong to the core (RETHINK Part 3 item 30): main catches them in `before-input-event`, before the
 * frame's renderer sees them, cancels them, and relays the chord here; with focus on the core page the shell's own
 * listener has them first. Every other key goes to the panel, which acts on it at once.
 */
import { RESERVED_CHORDS } from '@aplos/contract/panels/manifest';
import { PANEL_KEY_EVENT, parsePanelKeyMessage } from '../../../shared/panel-keys';

export type CoreChord = (typeof RESERVED_CHORDS)[number];

/** The fields of a keydown (DOM) or an Electron input event that decide a chord. */
export interface KeyInput {
  readonly key: string;
  readonly meta?: boolean;
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}

/** The reserved chord this key is, if any. */
export function coreChord(input: KeyInput): CoreChord | undefined {
  if (input.alt || input.shift) return input.key === 'Escape' ? 'escape' : undefined;
  if (input.key === 'Escape' && !input.meta && !input.control) return 'escape';
  if (input.key.toLowerCase() !== 'k') return undefined;
  if (input.meta && !input.control) return 'meta+k';
  if (input.control && !input.meta) return 'ctrl+k';
  return undefined;
}

export interface KeyRoute {
  /** The core runs the chord (closes the layer, opens the palette). */
  readonly core: (chord: CoreChord) => void;
  /** The key goes on to the panel. */
  readonly panel: () => void;
}

/**
 * The gate main runs for a key aimed at a panel frame: a reserved chord goes to the core and never to the panel.
 * Returns true when the key was taken (main then cancels it).
 */
export function routePanelKey(input: KeyInput, route: KeyRoute): boolean {
  const chord = coreChord(input);
  if (chord) {
    route.core(chord);
    return true;
  }
  route.panel();
  return false;
}

/** Main's relay of a reserved chord caught over a panel frame; null without a bridge (the browser preview). */
export type PanelChordSubscribe = (listener: (chord: CoreChord) => void) => () => void;

const CHORD_KEYS: Record<CoreChord, KeyboardEventInit> = {
  escape: { key: 'Escape', code: 'Escape' },
  'meta+k': { key: 'k', code: 'KeyK', metaKey: true },
  'ctrl+k': { key: 'k', code: 'KeyK', ctrlKey: true },
};

/** The keydown the shell's window listener hears for a relayed chord, so it runs the same command as a typed one. */
export function chordKeyInit(chord: CoreChord): KeyboardEventInit {
  return { ...CHORD_KEYS[chord], bubbles: true, cancelable: true };
}

/** Plays a relayed chord into the shell's key listener. */
export function replayCoreChord(chord: CoreChord, target: EventTarget = window): void {
  target.dispatchEvent(new KeyboardEvent('keydown', chordKeyInit(chord)));
}

/** The chord in one event from `window.aplos.subscribe`, or undefined for anything that is not exactly one. */
export function chordOfEvent(event: unknown): CoreChord | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const { type, payload } = event as { type?: unknown; payload?: unknown };
  return type === PANEL_KEY_EVENT ? parsePanelKeyMessage(payload)?.chord : undefined;
}

/** Main's relayed chords through preload's bridge; null without one (the browser preview, tests). */
export function bridgeChords(): PanelChordSubscribe | null {
  const bridge = typeof window === 'undefined' ? undefined : window.aplos;
  if (!bridge || typeof bridge.subscribe !== 'function') return null;
  return listener =>
    bridge.subscribe(
      event => {
        const chord = chordOfEvent(event);
        if (chord) listener(chord);
      },
      { only: [PANEL_KEY_EVENT] },
    );
}
