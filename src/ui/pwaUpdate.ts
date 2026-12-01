import { registerSW } from 'virtual:pwa-register';
import { t } from '../i18n/index.ts';

const OFFLINE_TOAST_MS = 5000;

/**
 * Registers the service worker (production builds only) with a controlled update
 * flow: a new version is never activated behind the player's back; a toast offers
 * to reload instead.
 */
export function setupPwaUpdates(container: HTMLElement): void {
  if (!('serviceWorker' in navigator)) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  container.append(toast);
  let hideTimer: number | undefined;

  const show = (message: string, actions: ReadonlyArray<[string, () => void]>): void => {
    window.clearTimeout(hideTimer);
    toast.replaceChildren();
    const text = document.createElement('span');
    text.textContent = message;
    toast.append(text);
    for (const [label, handler] of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button';
      button.textContent = label;
      button.addEventListener('click', handler, { once: true });
      toast.append(button);
    }
    toast.hidden = false;
  };
  const hide = (): void => {
    window.clearTimeout(hideTimer);
    toast.hidden = true;
  };

  const updateServiceWorker = registerSW({
    onNeedRefresh() {
      show(t('pwa.updateAvailable'), [
        [t('common.reload'), () => void updateServiceWorker(true)],
        [t('pwa.later'), hide],
      ]);
    },
    onOfflineReady() {
      show(t('pwa.offlineReady'), [[t('pwa.ok'), hide]]);
      hideTimer = window.setTimeout(hide, OFFLINE_TOAST_MS);
    },
    onRegisterError(error: unknown) {
      console.warn('Service worker registration failed', error);
    },
  });
}
