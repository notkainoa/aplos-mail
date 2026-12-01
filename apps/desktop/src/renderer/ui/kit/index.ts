import type { PaperKit, ThemeTokens } from '@aplos/contract/panels/kit';
import { createButton } from './button';
import { createKeyHint } from './keyHint';
import { createList } from './list';
import { createRow } from './row';
import { applyTheme } from './theme';

/**
 * The Paper kit a panel mounts (RETHINK Part 3 item 26; contract in @aplos/contract/panels/kit). Plain DOM, no
 * framework and no core code: a panel bundle imports this file and gets the parts and their stylesheet. `doc` is the
 * panel's own document (its sandboxed frame); it defaults to the global one.
 */
export function createPaperKit(doc: Document = document): PaperKit {
  return {
    row: props => createRow(doc, props),
    list: props => createList(doc, props),
    button: props => createButton(doc, props),
    keyHint: props => createKeyHint(doc, props),
    applyTheme: (theme: ThemeTokens, root?: HTMLElement) =>
      applyTheme(theme, root ?? doc.documentElement),
  };
}

export { ariaChord, chordParts, chordsFor, displayChord } from './chord';
export type { ChordParts, KeyBinding } from './chord';
export { themeTokensFrom } from './theme';
