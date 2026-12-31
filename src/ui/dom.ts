/** Tiny DOM helpers for the HUD/menus. No framework: the UI is small and static. */
import { t, type MessageKey } from '../i18n/index.ts';

export function controlKey(label: string) {
  const key = document.createElement('kbd');
  const mouse = label === '◧' ? 'left' : label === '◨' ? 'right' : label === '◉' ? 'wheel' : null;
  if (mouse) {
    key.dataset['mouse'] = mouse;
    key.setAttribute('aria-label', t(`school.${mouse}`));
  } else key.textContent = label;
  return key;
}

export function requireElement<T extends Element>(
  root: ParentNode,
  selector: string,
  type: abstract new (...args: never[]) => T,
): T {
  const element = root.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`UI element not found or wrong type: ${selector}`);
  }
  return element;
}

/** Writes text only when it changed (avoids needless layout/style work). */
export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/**
 * Creates an element from a static, trusted HTML template string and translates it
 * (`translateTree`). Templates carry no player-facing text of their own.
 */
export function fromTemplate<T extends Element>(html: string): T {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  const element = template.content.firstElementChild;
  if (!element) throw new Error('fromTemplate: empty template');
  translateTree(element);
  return element as T;
}

/**
 * Fills text from the active language: `data-i18n="key"` sets the text content and
 * `data-i18n-aria-label="key"` the accessible name. Call again after a language change.
 */
export function translateTree(root: Element): void {
  const apply = (element: Element): void => {
    const textKey = element.getAttribute('data-i18n');
    if (textKey) setText(element, t(textKey as MessageKey));
    const ariaKey = element.getAttribute('data-i18n-aria-label');
    if (ariaKey) element.setAttribute('aria-label', t(ariaKey as MessageKey));
  };
  apply(root);
  for (const element of root.querySelectorAll('[data-i18n], [data-i18n-aria-label]'))
    apply(element);
}
