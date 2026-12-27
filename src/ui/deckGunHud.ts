import { t } from '../i18n/index.ts';
import type {
  ArtilleryBlockReason,
  ArtilleryMountConfig,
  ArtilleryMountState,
  ArtilleryMountStateId,
} from '../simulation/artilleryMount.ts';
import { flatFireSuperelevationDeg } from '../simulation/artilleryProjectiles.ts';
import { SuperelevationTable } from '../simulation/gunSighting.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import {
  lamp,
  mechButton,
  setDisabled,
  setLamp,
  stopCameraPointerPropagation,
  svg,
  type LampState,
} from './components.ts';
import type { DeckGunAimView, FallOfShot } from './deckGunAimAssist.ts';
import { setText } from './dom.ts';
import { formatGunRange } from './format.ts';
import type { HudView, PanelContext, StationPanel } from './stationPanels.ts';

/**
 * Silent Hunter III/IV inspired WWII naval gunnery HUD for the 8.8 cm SK C/35 Deck Gun station.
 *
 * Displays strictly essential tactical telemetry:
 * - Remaining ammunition (8.8 cm HE)
 * - Mount state & mechanical reload progress bar
 * - Relative azimuth, elevation and sight magnification
 * - Mount structural condition
 * - Contextual unavailability / firing block banner when applicable
 * - Sober WWII naval optical reticle (optical mode: 1° deflection ticks and range stadia
 *   calibrated from the shell's ballistics, so laying the 1000 m mark on a target 1000 m away
 *   hits it; minimal open ring in normal gunner view).
 * - Barrel marker: where the gun actually points while it slews toward the ordered lay
 *   (the view centre); it merges into the reticle once the gun is laid.
 * - Sighting aids by assistance level (`DeckGunAimAssist`): estimated range to whatever is under
 *   the crosshair, a dashed amber ring where a shell fired now would land and, when assisted, its
 *   range, the suggested range mark and the last fall of shot.
 */
export class DeckGunPanel implements StationPanel {
  readonly element: HTMLElement;
  readonly #svg: SVGSVGElement;
  readonly #reticleGroup: SVGGElement;
  readonly #boreMarker: SVGGElement;
  readonly #impactMarker: SVGGElement;
  readonly #impactCallout: SVGGElement;
  readonly #impactLine: SVGPathElement;
  readonly #impactLabel: SVGTextElement;
  readonly #layMark: SVGGElement;
  readonly #superelevation: SuperelevationTable;
  readonly #magnificationButton: HTMLButtonElement;
  readonly #rangeBlock: HTMLElement;
  readonly #rangeReference: HTMLElement;
  readonly #rangeValue: HTMLElement;
  readonly #fallOfShotText: HTMLElement;
  readonly #rangeField: HTMLElement;
  readonly #opticalHint: string;
  readonly #showHints: () => boolean;
  #impactX = Number.NaN;
  #impactY = Number.NaN;
  #impactSide = 0;
  #lastImpactRangeM = Number.NaN;
  #layMarkY = Number.NaN;
  #lastReadoutKey = '';
  #lastRangeM = Number.NaN;
  #lastFallOfShot: FallOfShot = 'none';
  #lastFallOfShotRangeM = Number.NaN;
  #lastHint = '';
  readonly #captureHint: HTMLElement;
  readonly #finePointer: boolean;
  /** Bore superelevation per sight range mark (deg), from the configured shell ballistics. */
  readonly #rangeMarks: readonly { readonly label: string; readonly deg: number }[];
  #lastFov = 0;
  #boreX = Number.NaN;
  #boreY = Number.NaN;
  readonly #stateLamp: HTMLSpanElement;
  readonly #stateText: HTMLElement;
  readonly #reloadBarFill: HTMLElement;
  readonly #ammoText: HTMLElement;
  readonly #azimuthText: HTMLElement;
  readonly #elevationText: HTMLElement;
  readonly #zoomText: HTMLElement;
  readonly #conditionText: HTMLElement;
  readonly #banner: HTMLElement;
  readonly #fireButton: HTMLButtonElement;
  readonly #opticsButton: HTMLButtonElement;
  #lastOptical: boolean | null = null;
  #lastWidth = 0;
  #lastHeight = 0;
  #lastReloadPct = -1;
  #lastStateKey = '';

  constructor(
    ctx: PanelContext,
    actions: {
      readonly onFire: () => void;
      readonly onToggleOptics: () => void;
      readonly onStepZoom: () => void;
      readonly opticalHint: string;
      readonly showHints: () => boolean;
    },
  ) {
    const root = document.createElement('div');
    root.className = 'deck-gun-hud';
    root.dataset['hud'] = 'deck-gun';
    this.element = root;

    // The CSS surround and the etched ring share the same aperture.
    root.style.setProperty('--gun-aperture', `${SIGHT_RADIUS * 200}%`);
    const reticleSvg = svg('svg', {
      class: 'deck-gun-reticle-svg',
      'aria-hidden': 'true',
    });
    this.#svg = reticleSvg;
    this.#reticleGroup = svg('g', { class: 'deck-gun-reticle' }, reticleSvg);
    this.#boreMarker = svg('g', { class: 'deck-gun-bore', visibility: 'hidden' }, reticleSvg);
    svg('circle', { cx: 0, cy: 0, r: 7 }, this.#boreMarker);
    svg('line', { x1: -13, y1: 0, x2: -7, y2: 0 }, this.#boreMarker);
    svg('line', { x1: 7, y1: 0, x2: 13, y2: 0 }, this.#boreMarker);
    this.#layMark = svg('g', { class: 'deck-gun-lay', visibility: 'hidden' }, reticleSvg);
    svg('path', { d: 'M-22 -4L-15 0L-22 4M22 -4L15 0L22 4' }, this.#layMark);
    this.#impactMarker = svg('g', { class: 'deck-gun-impact', visibility: 'hidden' }, reticleSvg);
    svg('circle', { cx: 0, cy: 0, r: 9 }, this.#impactMarker);
    svg('path', { d: 'M-3 0H3M0 -3V3', class: 'impact-cross' }, this.#impactMarker);
    this.#impactCallout = svg(
      'g',
      { class: 'impact-callout', visibility: 'hidden' },
      this.#impactMarker,
    );
    this.#impactLine = svg('path', {}, this.#impactCallout);
    this.#impactLabel = svg('text', { y: 32 }, this.#impactCallout);
    this.#rangeMarks = sightRangeMarks(ctx.config.deckGun);
    this.#superelevation = new SuperelevationTable(
      ctx.config.deckGun,
      SIGHT_RANGE_MARKS_M[SIGHT_RANGE_MARKS_M.length - 1] ?? 0,
    );
    this.#opticalHint = actions.opticalHint;
    this.#showHints = actions.showHints;
    this.#finePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: fine)').matches;

    const captureHint = document.createElement('div');
    captureHint.className = 'deck-gun-capture-hint';
    captureHint.dataset['deckGun'] = 'capture-hint';
    captureHint.hidden = true;
    this.#captureHint = captureHint;

    // Sight readings beside the optical aperture (shown only in the optic).
    const info = document.createElement('div');
    info.className = 'deck-gun-sight-info';
    this.#magnificationButton = document.createElement('button');
    this.#magnificationButton.type = 'button';
    this.#magnificationButton.className = 'deck-gun-magnification';
    this.#magnificationButton.dataset['deckGun'] = 'magnification';
    this.#magnificationButton.dataset['interactive'] = '';
    this.#magnificationButton.title = t('deckGun.magnificationTip');
    stopCameraPointerPropagation(this.#magnificationButton, ctx.signal);
    this.#magnificationButton.addEventListener('click', actions.onStepZoom, {
      signal: ctx.signal,
    });
    this.#rangeBlock = document.createElement('div');
    this.#rangeBlock.className = 'deck-gun-range';
    const readout = (id: string): HTMLElement => {
      const el = document.createElement('span');
      el.dataset['deckGun'] = id;
      this.#rangeBlock.append(el);
      return el;
    };
    readout('range-label').textContent = t('deckGun.range');
    this.#rangeValue = readout('range');
    this.#rangeReference = readout('reference');
    this.#fallOfShotText = readout('fall-of-shot');
    this.#fallOfShotText.hidden = true;
    info.append(this.#magnificationButton, this.#rangeBlock);

    // 2. Contextual block / unavailability banner (hidden when clear to fire).
    const banner = document.createElement('div');
    banner.className = 'deck-gun-banner hud-plate';
    banner.dataset['deckGun'] = 'banner';
    banner.setAttribute('role', 'status');
    banner.hidden = true;
    this.#banner = banner;

    // 3. Compact weathered steel & brass gunnery data plate (upper-right below placards).
    const plate = document.createElement('aside');
    plate.className = 'deck-gun-plate hud-plate';
    plate.dataset['deckGun'] = 'telemetry';
    plate.dataset['interactive'] = '';
    stopCameraPointerPropagation(plate, ctx.signal);

    const header = document.createElement('div');
    header.className = 'deck-gun-header';
    const title = document.createElement('span');
    title.className = 'engraved';
    title.textContent = t('deckGun.title');
    const stateWrap = document.createElement('span');
    stateWrap.className = 'deck-gun-state';
    this.#stateLamp = lamp('off');
    this.#stateText = document.createElement('span');
    this.#stateText.dataset['deckGun'] = 'state';
    stateWrap.append(this.#stateLamp, this.#stateText);
    header.append(title, stateWrap);

    // Mechanical reload progress gauge.
    const reloadRow = document.createElement('div');
    reloadRow.className = 'deck-gun-reload';
    const reloadTrack = document.createElement('div');
    reloadTrack.className = 'deck-gun-reload-track';
    const reloadFill = document.createElement('div');
    reloadFill.className = 'deck-gun-reload-fill';
    reloadFill.dataset['deckGun'] = 'reload-fill';
    reloadTrack.append(reloadFill);
    reloadRow.append(reloadTrack);
    this.#reloadBarFill = reloadFill;

    // Core data rows: Ammo, Azimuth, Elevation, Sight, Condition.
    const grid = document.createElement('dl');
    grid.className = 'deck-gun-grid';
    const addField = (labelKey: Parameters<typeof t>[0], id: string): HTMLElement => {
      const dt = document.createElement('dt');
      dt.textContent = t(labelKey);
      const dd = document.createElement('dd');
      dd.dataset['deckGun'] = id;
      grid.append(dt, dd);
      return dd;
    };
    this.#ammoText = addField('deckGun.ammo', 'ammo');
    this.#rangeField = addField('deckGun.range', 'range-field');
    this.#azimuthText = addField('deckGun.azimuth', 'azimuth');
    this.#elevationText = addField('deckGun.elevation', 'elevation');
    this.#zoomText = addField('deckGun.sight', 'sight');
    this.#conditionText = addField('deckGun.condition', 'condition');

    const controls = document.createElement('div');
    controls.className = 'deck-gun-controls';
    this.#fireButton = mechButton(
      {
        label: t('deckGun.fire'),
        tip: t('deckGun.fireTip'),
        className: 'mech-guarded',
        onPress: actions.onFire,
      },
      ctx.signal,
    );
    this.#fireButton.dataset['deckGun'] = 'fire-btn';
    this.#opticsButton = mechButton(
      {
        label: t('deckGun.optics'),
        tip: t('deckGun.opticsTip'),
        toggle: true,
        onPress: actions.onToggleOptics,
      },
      ctx.signal,
    );
    this.#opticsButton.dataset['deckGun'] = 'optics-btn';
    controls.append(this.#fireButton, this.#opticsButton);

    plate.append(header, reloadRow, grid, controls);
    root.append(reticleSvg, info, captureHint, banner, plate);
  }

  update(snapshot: SimulationSnapshot, view: HudView): void {
    const mount = snapshot.submarine.deckGun;
    const optical = view.deckGunOptical ?? false;
    const mag = view.deckGunMagnification ?? 1;

    this.#updateReticle(optical, view.deckGunFovRad ?? 0);
    this.#updateBoreMarker(view.deckGunBoreNdcX ?? Number.NaN, view.deckGunBoreNdcY ?? Number.NaN);

    const aim = view.deckGunAim;
    if (aim) {
      this.#updateReadout(aim);
      this.#updateImpactMarker(aim, optical);
      this.#updateLayMark(aim, optical, view.deckGunFovRad ?? 0);
    }

    // Until the mouse is captured, how to capture it comes before anything else.
    const hint = !this.#finePointer
      ? ''
      : !(view.deckGunPointerLocked ?? false)
        ? t('deckGun.captureHint')
        : optical && this.#showHints()
          ? this.#opticalHint
          : '';
    if (hint !== this.#lastHint) {
      this.#lastHint = hint;
      setText(this.#captureHint, hint);
      this.#captureHint.hidden = hint === '';
    }

    if (!mount) return;

    const lit = view.deckGunReticleLit ?? false;
    const stateKey = `${lit}:${mount.state}:${mount.blockReason}:${mount.obstructed}:${optical}:${mag.toFixed(1)}`;
    if (stateKey !== this.#lastStateKey) {
      this.#lastStateKey = stateKey;
      this.element.dataset['optical'] = String(optical);
      this.element.dataset['lit'] = String(lit);
      this.element.dataset['gunState'] = mount.state;
      setLamp(this.#stateLamp, lampForMount(mount));
      setText(this.#stateText, formatMountState(mount.state));
      this.#opticsButton.setAttribute('aria-pressed', String(optical));
      setText(this.#magnificationButton, t('deckGun.magnification', { mag: mag.toFixed(1) }));
      setText(
        this.#opticsButton.firstElementChild!,
        t(optical ? 'common.close' : 'deckGun.optics'),
      );
      const canFire =
        (mount.state === 'READY' || mount.state === 'DAMAGED') &&
        mount.ammoRemaining > 0 &&
        !mount.obstructed;
      setDisabled(this.#fireButton, !canFire);

      const bannerMsg = bannerMessageFor(mount);
      this.#banner.hidden = bannerMsg === '';
      if (bannerMsg !== '') setText(this.#banner, bannerMsg);
    }

    const reloadPct = Math.round(mount.reloadProgress * 100);
    if (reloadPct !== this.#lastReloadPct) {
      this.#lastReloadPct = reloadPct;
      this.#reloadBarFill.style.width = `${reloadPct}%`;
    }

    setText(this.#ammoText, `${mount.ammoRemaining} / ${mount.maxAmmo}`);
    this.#ammoText.dataset['tone'] =
      mount.ammoRemaining <= 0 ? 'alert' : mount.ammoRemaining <= 15 ? 'warn' : 'normal';

    const relAz = Math.round(mount.azimuthDeg);
    const azText =
      relAz === 0
        ? '000°'
        : `${Math.abs(relAz).toString().padStart(3, '0')}° ${relAz > 0 ? t('deckGun.stbd') : t('deckGun.port')}`;
    setText(this.#azimuthText, azText);

    const elSign = mount.elevationDeg >= 0 ? '+' : '−';
    setText(this.#elevationText, `${elSign}${Math.abs(mount.elevationDeg).toFixed(1)}°`);

    setText(
      this.#zoomText,
      optical ? `${t('deckGun.opticalMode')} ${mag.toFixed(1)}×` : `${t('deckGun.normalMode')} 1×`,
    );

    const condPct = Math.round(mount.condition * 100);
    setText(this.#conditionText, `${condPct}%`);
    this.#conditionText.dataset['tone'] = condPct <= 0 ? 'alert' : condPct <= 55 ? 'warn' : 'ok';
  }

  /** Estimated range and last fall of shot; writes only when a shown value changes. */
  #updateReadout(aim: Readonly<DeckGunAimView>): void {
    const key = `${aim.assist}:${aim.reference}:${aim.spotting}`;
    if (key !== this.#lastReadoutKey) {
      this.#lastReadoutKey = key;
      this.element.dataset['assist'] = aim.assist;
      this.element.dataset['reference'] = aim.reference;
      this.element.dataset['spotting'] = String(aim.spotting);
      setText(this.#rangeReference, t(`deckGun.reference.${aim.reference}`));
    }
    if (!Object.is(aim.rangeM, this.#lastRangeM) || this.#rangeValue.textContent === '') {
      this.#lastRangeM = aim.rangeM;
      const text = Number.isNaN(aim.rangeM) ? '— — —' : formatGunRange(aim.rangeM);
      setText(this.#rangeValue, text);
      setText(this.#rangeField, text);
    }
    const fall = aim.assist === 'assisted' ? aim.fallOfShot : 'none';
    if (fall !== this.#lastFallOfShot || aim.fallOfShotRangeM !== this.#lastFallOfShotRangeM) {
      this.#lastFallOfShot = fall;
      this.#lastFallOfShotRangeM = aim.fallOfShotRangeM;
      this.#fallOfShotText.hidden = fall === 'none';
      this.#fallOfShotText.dataset['result'] = fall;
      if (fall !== 'none') {
        setText(
          this.#fallOfShotText,
          t(`deckGun.fallOfShot.${fall}`, { range: formatGunRange(aim.fallOfShotRangeM) }),
        );
      }
    }
  }

  /** Dashed ring where a shell fired now would land; hidden without a prediction or off the glass. */
  #updateImpactMarker(aim: Readonly<DeckGunAimView>, optical: boolean): void {
    const cx = this.#lastWidth * 0.5;
    const cy = this.#lastHeight * 0.5;
    const x = cx * (1 + aim.impactNdcX);
    const y = cy * (1 - aim.impactNdcY);
    const inView = optical
      ? Math.hypot(x - cx, y - cy) < Math.min(cx, cy) * 2 * SIGHT_RADIUS - IMPACT_EDGE_PX
      : x > IMPACT_EDGE_PX &&
        x < cx * 2 - IMPACT_EDGE_PX &&
        y > IMPACT_EDGE_PX &&
        y < cy * 2 - IMPACT_EDGE_PX;
    if (aim.assist === 'simulation' || !aim.impactValid || !inView) {
      if (!Number.isNaN(this.#impactX)) {
        this.#impactX = Number.NaN;
        this.#impactMarker.setAttribute('visibility', 'hidden');
        this.#impactCallout.setAttribute('visibility', 'hidden');
        this.#impactSide = 0;
      }
      return;
    }
    if (Number.isNaN(this.#impactX)) this.#impactMarker.setAttribute('visibility', 'visible');
    if (!(Math.abs(x - this.#impactX) < 0.25 && Math.abs(y - this.#impactY) < 0.25)) {
      this.#impactX = x;
      this.#impactY = y;
      this.#impactMarker.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    }
    const target = aim.impactOnShip ? 'ship' : 'water';
    if (this.#impactMarker.dataset['target'] !== target) {
      this.#impactMarker.dataset['target'] = target;
    }

    // The callout opens towards the emptier side of the glass; hysteresis stops it flapping.
    let side = 0;
    if (aim.assist === 'assisted') {
      side = this.#impactSide || 1;
      if (x > cx + IMPACT_EDGE_PX * 3) side = -1;
      else if (x < cx + IMPACT_EDGE_PX) side = 1;
    }
    if (side !== this.#impactSide) {
      this.#impactSide = side;
      this.#impactCallout.setAttribute('visibility', side === 0 ? 'hidden' : 'visible');
      if (side !== 0) {
        this.#impactLine.setAttribute('d', `M${side * 9} 5L${side * 26} 19H${side * 118}`);
        this.#impactLabel.setAttribute('x', String(side * 28));
        this.#impactLabel.setAttribute('text-anchor', side > 0 ? 'start' : 'end');
      }
    }
    if (side !== 0 && aim.impactRangeM !== this.#lastImpactRangeM) {
      this.#lastImpactRangeM = aim.impactRangeM;
      this.#impactLabel.textContent = `${t('deckGun.impact')} ${formatGunRange(aim.impactRangeM)}`;
    }
  }

  /** Suggested point of the vertical hair to lay on the ranged vessel's waterline (assisted). */
  #updateLayMark(aim: Readonly<DeckGunAimView>, optical: boolean, fovRad: number): void {
    const deg =
      optical && aim.assist === 'assisted' && aim.reference === 'vessel' && fovRad > 0
        ? this.#superelevation.at(aim.rangeM)
        : Number.NaN;
    const h = this.#lastHeight;
    const drop = (Math.tan(deg * DEG) * h * 0.5) / Math.tan(fovRad * 0.5);
    const y = drop < Math.min(this.#lastWidth, h) * SIGHT_RADIUS - 8 ? h * 0.5 + drop : Number.NaN;
    if (Object.is(y, this.#layMarkY)) return;
    this.#layMarkY = y;
    this.#layMark.setAttribute('visibility', Number.isNaN(y) ? 'hidden' : 'visible');
    if (Number.isNaN(y)) return;
    this.#layMark.setAttribute(
      'transform',
      `translate(${(this.#lastWidth * 0.5).toFixed(1)} ${y.toFixed(1)})`,
    );
  }

  /** Places the actual-bore marker; hidden when off-view or within a few px of the centre. */
  #updateBoreMarker(ndcX: number, ndcY: number): void {
    const w = this.#lastWidth || 1280;
    const h = this.#lastHeight || 720;
    const x = Number.isFinite(ndcX) ? w * 0.5 * (1 + ndcX) : Number.NaN;
    const y = Number.isFinite(ndcY) ? h * 0.5 * (1 - ndcY) : Number.NaN;
    const visible =
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Math.hypot(x - w * 0.5, y - h * 0.5) > BORE_MARKER_HIDE_PX;
    if (!visible) {
      if (!Number.isNaN(this.#boreX)) {
        this.#boreX = Number.NaN;
        this.#boreY = Number.NaN;
        this.#boreMarker.setAttribute('visibility', 'hidden');
        this.element.dataset['laid'] = 'true';
      }
      return;
    }
    if (Math.abs(x - this.#boreX) < 0.5 && Math.abs(y - this.#boreY) < 0.5) return;
    if (Number.isNaN(this.#boreX)) {
      this.#boreMarker.setAttribute('visibility', 'visible');
      this.element.dataset['laid'] = 'false';
    }
    this.#boreX = x;
    this.#boreY = y;
    this.#boreMarker.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
  }

  #updateReticle(optical: boolean, fovRad: number): void {
    const w = this.element.clientWidth || 1280;
    const h = this.element.clientHeight || 720;
    if (
      optical === this.#lastOptical &&
      w === this.#lastWidth &&
      h === this.#lastHeight &&
      fovRad === this.#lastFov
    ) {
      return;
    }
    this.#lastOptical = optical;
    this.#lastWidth = w;
    this.#lastHeight = h;
    this.#lastFov = fovRad;
    // Screen px per unit tangent of an angle off the view axis (vertical FOV, square pixels).
    const pxPerTan = fovRad > 0 ? (h * 0.5) / Math.tan(fovRad * 0.5) : 0;

    this.#svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const r = Math.min(w, h) * SIGHT_RADIUS;

    const g = this.#reticleGroup;
    while (g.firstChild) g.firstChild.remove();

    if (optical) {
      // Etched naval gun sight: outer bezel, 1° deflection ticks, calibrated range stadia below
      // the centre and an open centre gap so distant ships stay legible.
      svg('circle', { cx, cy, r, class: 'reticle-ring' }, g);
      svg('line', { x1: cx - r, y1: cy, x2: cx - 10, y2: cy }, g);
      svg('line', { x1: cx + 10, y1: cy, x2: cx + r, y2: cy }, g);
      svg('line', { x1: cx, y1: cy - r, x2: cx, y2: cy - 10 }, g);
      svg('line', { x1: cx, y1: cy + 10, x2: cx, y2: cy + r }, g);
      // Central aiming chevron / hairline post.
      svg(
        'path',
        { d: `M${cx - 6} ${cy + 9}L${cx} ${cy}L${cx + 6} ${cy + 9}`, class: 'reticle-post' },
        g,
      );
      if (pxPerTan > 0) {
        // Deflection (lead) ticks every degree; every fifth one taller.
        for (let i = 1; i < 90; i++) {
          const dx = Math.tan(i * SIGHT_DEFLECTION_TICK_DEG * DEG) * pxPerTan;
          if (dx > r - 6) break;
          const tickH = i % 5 === 0 ? 10 : 5;
          for (const side of [-1, 1]) {
            const tx = cx + side * dx;
            svg('line', { x1: tx, y1: cy - tickH, x2: tx, y2: cy + tickH }, g);
          }
        }
        // Range stadia: lay the mark on the target's waterline at that range (hectometres).
        for (let i = 0; i < this.#rangeMarks.length; i++) {
          const mark = this.#rangeMarks[i];
          if (!mark) continue;
          const ty = cy + Math.tan(mark.deg * DEG) * pxPerTan;
          if (ty > cy + r - 8) break;
          const halfW = i % 2 === 0 ? 8 : 14;
          svg('line', { x1: cx - halfW, y1: ty, x2: cx + halfW, y2: ty }, g);
          const label = svg(
            'text',
            { x: cx + halfW + 4, y: ty + 4, class: 'reticle-range-label' },
            g,
          );
          label.textContent = mark.label;
        }
      }
    } else {
      // Normal Gunner View: subtle, restrained brass/iron open aim ring + four short compass ticks.
      const nr = 18;
      svg('circle', { cx, cy, r: nr, class: 'reticle-ring-normal' }, g);
      svg('line', { x1: cx - nr - 10, y1: cy, x2: cx - nr + 3, y2: cy }, g);
      svg('line', { x1: cx + nr - 3, y1: cy, x2: cx + nr + 10, y2: cy }, g);
      svg('line', { x1: cx, y1: cy - nr - 10, x2: cx, y2: cy - nr + 3 }, g);
      svg('line', { x1: cx, y1: cy + nr - 3, x2: cx, y2: cy + nr + 10 }, g);
      svg('circle', { cx, cy, r: 1.5, class: 'reticle-dot' }, g);
    }
  }
}

function lampForMount(mount: ArtilleryMountState): LampState {
  if (mount.state === 'DESTROYED' || mount.state === 'UNAVAILABLE') return 'alert';
  if (mount.ammoRemaining <= 0 || mount.obstructed) return 'alert';
  if (mount.state === 'READY') return 'ok';
  if (mount.state === 'DAMAGED') return 'warn';
  if (mount.state === 'RELOADING' || mount.state === 'DEPLOYING' || mount.state === 'FIRING') {
    return 'warn';
  }
  return 'off';
}

export function formatMountState(state: ArtilleryMountStateId): string {
  return t(`deckGun.state.${state}`);
}

export function formatBlockReason(reason: ArtilleryBlockReason): string {
  if (reason === 'none') return '';
  return t(`deckGun.reason.${reason}`);
}

function bannerMessageFor(mount: ArtilleryMountState): string {
  if (mount.blockReason === 'none' || mount.blockReason === 'reloading') return '';
  return formatBlockReason(mount.blockReason);
}

const SIGHT_RADIUS = 0.42;
const DEG = Math.PI / 180;
/** Spacing of the optical sight's deflection (lead) ticks, deg. */
const SIGHT_DEFLECTION_TICK_DEG = 1;
/** Sight range stadia, m (labelled in hectometres). */
const SIGHT_RANGE_MARKS_M: readonly number[] = [500, 1000, 1500, 2000, 2500, 3000, 4000];
/** Below this distance (px) from the centre the barrel counts as laid and its marker hides. */
const BORE_MARKER_HIDE_PX = 3;

/** The fall-of-shot marker hides this close to the rim of the glass or the screen, px. */
const IMPACT_EDGE_PX = 14;

/** Range stadia from the mount's shell ballistics (marks beyond maximum range are dropped). */
export function sightRangeMarks(
  config: ArtilleryMountConfig,
): readonly { readonly label: string; readonly deg: number }[] {
  const marks: { label: string; deg: number }[] = [];
  for (const rangeM of SIGHT_RANGE_MARKS_M) {
    const deg = flatFireSuperelevationDeg(rangeM, config.muzzleVelocityMps, config.dragCoeffPerM);
    if (Number.isFinite(deg)) marks.push({ label: String(rangeM / 100), deg });
  }
  return marks;
}
