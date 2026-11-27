export interface Disposable {
  dispose(): void;
}

/**
 * Collects teardown work for one owner (session, app, widget).
 * DOM listeners are registered with a shared AbortSignal, so a single abort()
 * removes all of them; other resources register explicit callbacks.
 * Disposal runs in reverse registration order and is idempotent.
 */
export class DisposableBag implements Disposable {
  readonly #controller = new AbortController();
  readonly #callbacks: Array<() => void> = [];
  #disposed = false;

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** addEventListener bound to this bag's lifetime. */
  listen<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    listener: (event: WindowEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void;
  listen<K extends keyof DocumentEventMap>(
    target: Document,
    type: K,
    listener: (event: DocumentEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void;
  listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void;
  listen(
    target: EventTarget,
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ): void;
  listen(
    target: EventTarget,
    type: string,
    listener: (event: Event) => void,
    options: AddEventListenerOptions = {},
  ): void {
    if (this.#disposed) throw new Error('DisposableBag: listen() after dispose()');
    target.addEventListener(type, listener, { ...options, signal: this.#controller.signal });
  }

  /** Registers a teardown callback. */
  add(callback: () => void): void {
    if (this.#disposed) throw new Error('DisposableBag: add() after dispose()');
    this.#callbacks.push(callback);
  }

  /** Registers a disposable resource and returns it. */
  use<T extends Disposable>(resource: T): T {
    this.add(() => resource.dispose());
    return resource;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#controller.abort();
    const errors: unknown[] = [];
    for (let i = this.#callbacks.length - 1; i >= 0; i--) {
      try {
        this.#callbacks[i]?.();
      } catch (error) {
        errors.push(error);
      }
    }
    this.#callbacks.length = 0;
    if (errors.length > 0) throw new AggregateError(errors, 'Errors while disposing resources');
  }
}
