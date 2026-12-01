// A small fake of the core side of the panel wall, for the story page only. Until the panel host lands on next,
// it stands in for the core: it sends the theme message (read from the kit's own tokens.css, as the core would
// read the user's theme file), sends a keys message, and confirms or refuses a proposed write after a beat.
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import type { ThemeScheme } from '@aplos/contract/panels/kit';
import type { KeyBinding } from '../chord';

export interface FakeThemeMessage {
  readonly scheme: ThemeScheme;
  readonly colors: Readonly<Record<string, string>>;
}

/** The theme message for `scheme`: every Paper colour token's value from tokens.css. */
export function fakeThemeMessage(doc: Document, scheme: ThemeScheme): FakeThemeMessage {
  const root = doc.documentElement;
  const before = root.getAttribute('data-theme');
  for (const token of PAPER_COLOR_TOKENS) root.style.removeProperty(token);
  if (scheme === 'night') root.setAttribute('data-theme', 'dark');
  else root.removeAttribute('data-theme');
  const style = doc.defaultView?.getComputedStyle(root);
  const colors: Record<string, string> = {};
  for (const token of PAPER_COLOR_TOKENS)
    colors[token] = style?.getPropertyValue(token).trim() ?? '';
  if (before === null) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', before);
  return { scheme, colors };
}

/** The keys message: the bindings the story's list panel reads. */
export const FAKE_KEYS: readonly KeyBinding[] = [
  { context: 'list', chord: 'j', command: 'next' },
  { context: 'list', chord: 'ArrowDown', command: 'next' },
  { context: 'list', chord: 'k', command: 'previous' },
  { context: 'list', chord: 'ArrowUp', command: 'previous' },
  { context: 'list', chord: 'e', command: 'done' },
  { context: 'list', chord: 'Enter', command: 'open' },
];

export type FakeVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** The core's answer to a proposed write: ids in `refuse` are refused once with a plain reason. */
export function fakeCore(refuse: ReadonlySet<string>, delayMs: number) {
  const refused = new Set<string>();
  return {
    propose(id: string): Promise<FakeVerdict> {
      return new Promise(resolve => {
        setTimeout(() => {
          if (refuse.has(id) && !refused.has(id)) {
            refused.add(id);
            resolve({ ok: false, reason: 'Couldn’t mark done.' });
            return;
          }
          resolve({ ok: true });
        }, delayMs);
      });
    },
  };
}

/** The chord a keydown is, in the keys file's syntax; null while an IME is composing (DESIGN 5 rule 10). */
export function chordOf(event: KeyboardEvent): string | null {
  if (event.isComposing) return null;
  const mods = [
    event.ctrlKey && 'ctrl',
    event.altKey && 'alt',
    event.shiftKey && 'shift',
    event.metaKey && 'cmd',
  ];
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return [...mods.filter(Boolean), key].join('+');
}
