/**
 * Records addEventListener/removeEventListener calls on every EventTarget so a
 * test can assert that nothing registered during a lifetime is left behind.
 */
interface Registration {
  readonly target: EventTarget;
  readonly type: string;
  readonly listener: EventListenerOrEventListenerObject;
  readonly capture: boolean;
  readonly signal: AbortSignal | undefined;
  removed: boolean;
}

const captureOf = (options?: boolean | EventListenerOptions): boolean =>
  typeof options === 'boolean' ? options : Boolean(options?.capture);

export class ListenerTracker {
  readonly registrations: Registration[] = [];
  #originalAdd = EventTarget.prototype.addEventListener;
  #originalRemove = EventTarget.prototype.removeEventListener;

  install(): void {
    const registrations = this.registrations;
    const originalAdd = this.#originalAdd;
    const originalRemove = this.#originalRemove;
    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (listener) {
        registrations.push({
          target: this,
          type,
          listener,
          capture: captureOf(options),
          signal: typeof options === 'object' ? options.signal : undefined,
          removed: false,
        });
      }
      return originalAdd.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ) {
      for (const r of registrations) {
        if (
          !r.removed &&
          r.target === this &&
          r.type === type &&
          r.listener === listener &&
          r.capture === captureOf(options)
        ) {
          r.removed = true;
        }
      }
      return originalRemove.call(this, type, listener, options);
    };
  }

  uninstall(): void {
    EventTarget.prototype.addEventListener = this.#originalAdd;
    EventTarget.prototype.removeEventListener = this.#originalRemove;
  }

  /** Registrations still attached (not removed, signal not aborted). */
  active(filter: (r: Registration) => boolean = () => true): Registration[] {
    return this.registrations.filter((r) => !r.removed && !r.signal?.aborted && filter(r));
  }
}
