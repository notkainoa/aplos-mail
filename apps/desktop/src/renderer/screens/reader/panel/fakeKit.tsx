/**
 * A stand-in Paper kit for tests and previews, until the real kit lands on next: each part is the core's own UI
 * component rendered into the element the kit hands back. Only `button`, `keyHint` and `applyTheme` are filled in;
 * the reader uses no rows or lists.
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ButtonProps, KeyHintProps, KitHandle, PaperKit } from '@aplos/contract/panels/kit';
import { formatChord, parseChord } from '../../../commands/keys';
import { Button } from '../../../ui/buttons-keys/Button';
import { KeyCaps } from '../../../ui/buttons-keys/Kbd';

function caption(chord: string): string {
  try {
    return formatChord(parseChord(chord));
  } catch {
    return chord;
  }
}

function hintOf(props: KeyHintProps) {
  return createElement(KeyCaps, { caps: props.keys.map(chord => ({ chord: caption(chord) })) });
}

function buttonOf(props: ButtonProps) {
  const button = createElement(Button, {
    label: props.label,
    variant: props.variant === 'primary' ? 'filled' : 'text',
    disabled: props.disabled,
    onPress: props.onPress,
  });
  if (!props.keyHint) return button;
  return createElement(
    'span',
    { className: 'aplos-fake-kit__pair' },
    button,
    hintOf(props.keyHint),
  );
}

function mount<P>(props: P, draw: (props: P) => ReturnType<typeof createElement>): KitHandle<P> {
  const element = document.createElement('span');
  const root = createRoot(element);
  let current = props;
  root.render(draw(current));
  return {
    element,
    update(next) {
      current = { ...current, ...next };
      root.render(draw(current));
    },
    destroy() {
      queueMicrotask(() => root.unmount());
      element.remove();
    },
  };
}

export function createFakeKit(): PaperKit {
  return {
    row: () => {
      throw new Error('The fake kit has no rows');
    },
    list: () => {
      throw new Error('The fake kit has no lists');
    },
    button: props => mount(props, buttonOf),
    keyHint: props => mount(props, hintOf),
    applyTheme: (theme, root = document.documentElement) => {
      root.dataset.theme = theme.scheme === 'night' ? 'dark' : 'light';
    },
  };
}
