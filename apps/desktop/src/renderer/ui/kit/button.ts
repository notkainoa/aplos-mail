import type { ButtonProps, KitHandle } from '@aplos/contract/panels/kit';
import { clear, listen, make, setAttr } from './dom';
import { ariaShortcuts, renderHintBody, renderKeycaps } from './keyHint';
import { attachTooltip } from './tooltip';

/**
 * A button. `primary` is the screen's one filled accent action and shows its keys on the button; `plain` and `quiet`
 * are text buttons whose keys show in the tooltip, never on hover in the row (DESIGN 5.6, 6.1). It presses on click
 * and on Space or Return while focused, as a native button does; disabled never presses.
 */
export function createButton(doc: Document, initial: ButtonProps): KitHandle<ButtonProps> {
  let props = initial;
  const element = make(doc, 'button', 'kit-button');
  element.type = 'button';
  const tooltip = attachTooltip(doc, element);

  function render(): void {
    const variant = props.variant ?? 'plain';
    const keys = props.keyHint?.keys ?? [];
    clear(element);
    element.setAttribute('data-variant', variant);
    element.disabled = props.disabled === true;
    const label = make(doc, 'span', 'kit-button__label');
    label.textContent = props.label;
    element.appendChild(label);
    if (variant === 'primary' && keys.length > 0) {
      const caps = renderKeycaps(doc, keys);
      caps.setAttribute('aria-hidden', 'true');
      element.appendChild(caps);
    }
    setAttr(element, 'aria-keyshortcuts', ariaShortcuts(keys));
    const showTip = variant !== 'primary' && keys.length > 0;
    tooltip.setContent(
      showTip ? renderHintBody(doc, props.keyHint?.label ?? props.label, keys) : null,
    );
  }

  const unlisten = listen<MouseEvent>(element, 'click', event => {
    if (props.disabled) {
      event.preventDefault();
      return;
    }
    props.onPress();
  });

  render();
  return {
    element,
    update(next) {
      props = { ...props, ...next };
      render();
    },
    destroy() {
      unlisten();
      tooltip.destroy();
      element.remove();
    },
  };
}
