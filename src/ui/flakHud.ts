import { t } from '../i18n/index.ts';
import { magazineRemaining } from '../simulation/artilleryMount.ts';
import { normalizeHeadingDeg, shortestHeadingDeltaDeg } from '../simulation/math.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import { formatBlockReason, formatMountState } from './deckGunHud.ts';
import { fromTemplate, setText } from './dom.ts';
import type { HudView, PanelContext, StationPanel } from './stationPanels.ts';

function place(el: HTMLElement, x = NaN, y = NaN) {
  el.hidden = !(Math.abs(x) < 1 && Math.abs(y) < 1);
  if (!el.hidden) {
    el.style.left = 50 + x * 50 + '%';
    el.style.top = 50 - y * 50 + '%';
  }
}
const degrees = (n: number) =>
  String(Math.round(normalizeHeadingDeg(n)) % 360).padStart(3, '0') + '°';

export class FlakPanel implements StationPanel {
  readonly element = fromTemplate<HTMLElement>(`
<div class="flak-hud">
<div class="flak-heading"><b data-i18n="station.flak.label"></b><span data-flak="angles"></span></div>
<div class="flak-contact" data-flak="contact"></div>
<svg class="flak-ring" viewBox="-110 -110 220 220" fill="none" stroke="currentColor" aria-hidden="true">
<circle r="90"/><circle r="58"/><circle r="28"/><circle r="3"/>
<path d="M-104 0H-10M10 0H104M0 -104V-10M0 10V104M-64 -64L-41 -41M41 -41L64 -64M-64 64L-41 41M41 41L64 64"/>
<path stroke-width="3" d="M-104 0H-90M90 0H104M0 -104V-90M0 90V104"/>
</svg>
<div class="flak-marker flak-bore" hidden></div><div class="flak-marker flak-lead" hidden></div>
<div class="flak-notice" hidden></div>
<div class="flak-bottom">
<div class="flak-hint"></div>
<div class="flak-console">
<button data-flak="exit" data-i18n="hud.ctx.exitShort"></button>
<button data-flak="dive" data-i18n="preset.crashDive" data-i18n-aria-label="order.crashDive"></button>
<div class="flak-loader">
<div><strong data-flak="rounds"></strong><span data-flak="status"></span></div>
<div class="flak-track"><div></div></div>
</div>
<button data-flak="zoom" data-i18n-aria-label="deckGun.optics"></button>
<button data-flak="fire" data-i18n="deckGun.fire"></button>
</div></div></div>`);
  readonly #angles = this.element.querySelector<HTMLElement>('[data-flak="angles"]')!;
  readonly #rounds = this.element.querySelector<HTMLElement>('[data-flak="rounds"]')!;
  readonly #track = this.element.querySelector<HTMLElement>('.flak-track div')!;
  readonly #status = this.element.querySelector<HTMLElement>('[data-flak="status"]')!;
  readonly #zoom = this.element.querySelector<HTMLButtonElement>('[data-flak="zoom"]')!;
  readonly #fire = this.element.querySelector<HTMLButtonElement>('[data-flak="fire"]')!;
  readonly #bore = this.element.querySelector<HTMLElement>('.flak-bore')!;
  readonly #lead = this.element.querySelector<HTMLElement>('.flak-lead')!;
  readonly #contact = this.element.querySelector<HTMLElement>('.flak-contact')!;
  readonly #notice = this.element.querySelector<HTMLElement>('.flak-notice')!;
  readonly #hint = this.element.querySelector<HTMLElement>('.flak-hint')!;
  readonly #config;
  readonly #showHints;
  constructor(
    ctx: PanelContext,
    trigger: (held: boolean) => void,
    zoom: () => void,
    key: string,
    showHints: () => boolean,
  ) {
    this.#showHints = showHints;
    this.#config = ctx.config.flak;
    this.#hint.textContent = t('flak.hint', { key });
    this.#rounds.title = t('flak.ammo');
    const options = { signal: ctx.signal };
    this.#zoom.addEventListener('click', zoom, options);
    this.element
      .querySelector('[data-flak="exit"]')!
      .addEventListener('click', ctx.onClose, options);
    this.element
      .querySelector('[data-flak="dive"]')!
      .addEventListener('click', () => ctx.trigger('crashDive'), options);
    let pointer: number | null = null;
    const release = () => {
      pointer = null;
      trigger(false);
    };
    this.#fire.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || pointer !== null) return;
        e.preventDefault();
        pointer = e.pointerId;
        if (this.#fire.setPointerCapture) this.#fire.setPointerCapture(pointer);
        trigger(true);
      },
      options,
    );
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      this.#fire.addEventListener(
        event,
        (e) => {
          if (e.pointerId === pointer) release();
        },
        options,
      );
    this.#fire.addEventListener(
      'click',
      (e) => {
        if (e.detail === 0) {
          trigger(true);
          release();
        }
      },
      options,
    );
    window.addEventListener('blur', release, options);
  }
  update(s: SimulationSnapshot, v: HudView) {
    const gun = s.submarine.flak;
    if (!gun) return;
    const sight = v.flakSight;
    this.#hint.hidden = !this.#showHints();
    const az = s.submarine.headingDeg + this.#config.restFacingDeg + gun.azimuthDeg;
    setText(this.#angles, degrees(az) + '  /  +' + Math.round(gun.elevationDeg) + '°');
    setText(this.#zoom, (v.deckGunMagnification ?? 1) + '×');
    const size = this.#config.magazine!.size;
    const changing = gun.shotsFired > 0 && gun.shotsFired % size === 0 && gun.reloadRemainingS > 0;
    const rounds = changing ? 0 : magazineRemaining(gun, this.#config);
    setText(this.#rounds, rounds + ' / ' + (gun.ammoRemaining - rounds));
    const blocked = gun.obstructed || !gun.ammoRemaining;
    this.element.classList.toggle('blocked', blocked);
    this.element.classList.toggle('lit', !!v.deckGunReticleLit);
    this.element.classList.toggle('loading', changing);
    this.#track.style.width = 100 * (changing ? gun.reloadProgress : rounds / size) + '%';
    setText(
      this.#status,
      !gun.ammoRemaining
        ? formatBlockReason('outOfAmmo')
        : gun.obstructed
          ? t('flak.blocked')
          : changing
            ? t('flak.reload')
            : gun.state === 'RELOADING'
              ? formatMountState('FIRING')
              : formatMountState(gun.state),
    );
    place(this.#bore, v.deckGunBoreNdcX, v.deckGunBoreNdcY);
    place(this.#lead, sight?.lead.x, sight?.lead.y);
    const p = sight?.target;
    this.#contact.hidden = !p;
    if (p && sight) {
      const turn = shortestHeadingDeltaDeg(az, sight.bearing);
      setText(
        this.#contact,
        (turn < -4 ? '◀  ' : '') +
          t(`air.${p.model}`) +
          '  ·  ' +
          degrees(sight.bearing) +
          '  ·  ' +
          Math.round(sight.rangeM / 10) * 10 +
          ' m' +
          (turn > 4 ? '  ▶' : ''),
      );
    }
    this.#notice.hidden = !sight?.notice || s.timeS > sight.untilS;
    if (!this.#notice.hidden && sight?.notice) setText(this.#notice, t(`air.${sight.notice}`));
  }
}
