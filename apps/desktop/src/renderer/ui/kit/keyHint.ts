import type { KeyHintProps, KitHandle } from '@aplos/contract/panels/kit';
import { ariaChord, chordParts } from './chord';
import { clear, make, setAttr } from './dom';

/** One keycap: modifier glyphs, then the key, in the --keycap plate (DESIGN 6.2). */
export function renderKeycap(doc: Document, chord: string): HTMLElement {
  const { mods, key } = chordParts(chord);
  const cap = make(doc, 'kbd', 'kit-kbd');
  for (const mod of mods) {
    const glyph = make(doc, 'span', 'kit-kbd__mod');
    glyph.textContent = mod;
    cap.appendChild(glyph);
  }
  cap.appendChild(doc.createTextNode(key));
  return cap;
}

/** The keycaps for every chord of one command, joined by a quiet "or". */
export function renderKeycaps(doc: Document, keys: readonly string[]): HTMLElement {
  const caps = make(doc, 'span', 'kit-keys');
  keys.forEach((chord, index) => {
    if (index > 0) {
      const word = make(doc, 'span', 'kit-keys__or');
      word.textContent = 'or';
      caps.appendChild(word);
    }
    caps.appendChild(renderKeycap(doc, chord));
  });
  return caps;
}

/** The tooltip body: the action's label, then its keys (DESIGN 6.11). */
export function renderHintBody(doc: Document, label: string, keys: readonly string[]): HTMLElement {
  const line = make(doc, 'span', 'kit-tip__line');
  const text = make(doc, 'span', 'kit-tip__label');
  text.textContent = label;
  line.appendChild(text);
  if (keys.length > 0) line.appendChild(renderKeycaps(doc, keys));
  return line;
}

export function ariaShortcuts(keys: readonly string[]): string | undefined {
  return keys.length > 0 ? keys.map(ariaChord).join(' ') : undefined;
}

/**
 * A key hint: the keycaps a command's chords read as. With a label it is the label beside the caps, and the caps
 * name the command to a screen reader too. It shows the keys the core sent; it never binds them.
 */
export function createKeyHint(doc: Document, initial: KeyHintProps): KitHandle<KeyHintProps> {
  let props = initial;
  const element = make(doc, 'span', 'kit-key-hint');

  function render(): void {
    clear(element);
    if (props.label) {
      const label = make(doc, 'span', 'kit-key-hint__label');
      label.textContent = props.label;
      element.appendChild(label);
    }
    element.appendChild(renderKeycaps(doc, props.keys));
    setAttr(element, 'aria-keyshortcuts', ariaShortcuts(props.keys));
  }

  render();
  return {
    element,
    update(next) {
      props = { ...props, ...next };
      render();
    },
    destroy() {
      element.remove();
    },
  };
}
