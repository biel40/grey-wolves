/** Tiny DOM helpers for the HUD/menus. No framework: the UI is small and static. */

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

/** Creates an element from a static, trusted HTML template string. */
export function fromTemplate<T extends Element>(html: string): T {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  const element = template.content.firstElementChild;
  if (!element) throw new Error('fromTemplate: empty template');
  return element as T;
}
