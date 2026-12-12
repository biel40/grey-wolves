import type { Disposable } from '../core/lifecycle.ts';
import { MOON_SIZE, moonPixels } from '../core/moon.ts';

/**
 * Lightweight 2D Canvas fallback backdrop for low-end devices or environments where
 * the 3D Babylon menu scene is disabled (`quality === 'low'` or headless).
 * Supports both intro shots: the broadside WWII merchant cargo ship through the
 * periscope and the Type VIIC on a moonlit North Atlantic swell.
 */

export type TitleBackdropView = 'periscope' | 'submarine';

/** Deterministic hash of an integer to [0, 1). */
export function hash01(n: number): number {
  let h = Math.imul(n | 0, 0x2c1b3c6d) ^ 0x297a2d39;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Organic North Atlantic swell elevation (fraction of canvas height) at x01 in [0, 1]. */
export function swell(layer: number, x01: number, timeS: number): number {
  const a = 0.0045 + layer * 0.0048;
  const k = 7.5 - layer * 1.9;
  const w = 0.42 + layer * 0.16;
  return (
    a * Math.sin(x01 * k * 6.283 + timeS * w) +
    a * 0.52 * Math.sin(x01 * k * 14.3 - timeS * w * 1.55 + 1.2) +
    a * 0.22 * Math.sin(x01 * k * 31.7 + timeS * w * 2.4 + 3.8)
  );
}

const HORIZON = 0.52;
/** Inside the circular lens the moon is magnified along with the merchant. */
export function moonPlacement(w: number, h: number, view: TitleBackdropView) {
  const size = Math.min(w, h);
  return view === 'periscope'
    ? { x: w / 2 + size * 0.17, y: h / 2 - size * 0.23, radius: size * 0.066 }
    : { x: w * 0.76, y: h * 0.24, radius: Math.min(h * 0.043, size * 0.058) };
}

const SEA_LAYERS = [
  { base: 0.54, colour: '#122336', crestAlpha: 0.14 },
  { base: 0.615, colour: '#0b1928', crestAlpha: 0.16 },
  { base: 0.705, colour: '#06101c', crestAlpha: 0.15 },
] as const;
/** Foreground wave band where the U-boat floats. */
const BOAT_LAYER_INDEX = 1;
const RAIN_STREAKS = 95;
const MAX_PIXEL_RATIO = 1.25;

/**
 * Historically proportioned German Type VIIC (U-96, LOA 67.1 m) above-water profile in
 * real metres (x = -z so bow faces left at -33.55 m, stern at +33.55 m; y up is negative
 * for Canvas 2D, waterline y = 0). Derived from `src/rendering/uboat/typeVIIC.ts`.
 */
const HULL_CASING: ReadonlyArray<readonly [number, number]> = [
  [-33.55, -2.75], // Raked Atlantic bow tip
  [-32.56, -2.75],
  [-29.0, -2.35],
  [-25.0, -1.95],
  [-20.0, -1.55],
  [-14.0, -1.25],
  [-8.0, -1.15],
  [10.0, -1.15],
  [20.0, -1.1],
  [30.0, -1.03],
  [33.36, -0.96], // Cruiser stern deck
  [33.55, -0.45],
  [32.9, 0.7], // Stern waterline
  [-31.6, 0.7], // Bow waterline
  [-32.5, -0.7],
  [-33.15, -1.85],
];

/** Turm 0 conning tower, spray shield and stepped aft Wintergarten flak platform (metres). */
const CONNING_TOWER: ReadonlyArray<readonly [number, number]> = [
  [-5.7, -1.15],
  [-5.35, -2.3],
  [-4.85, -3.75],
  [-4.3, -4.86], // Forward bridge bulwark with spray deflector
  [-4.45, -4.96],
  [-3.8, -4.98],
  [1.6, -4.86], // Bridge aft coaming
  [2.1, -4.45],
  [2.35, -3.62], // Step down to Wintergarten
  [5.45, -3.55], // Wintergarten flak rail
  [5.85, -2.75],
  [6.1, -1.15],
];

/** External saddle ballast tank shoulder rising slightly along midships waterline. */
const SADDLE_TANK_SHOULDER: ReadonlyArray<readonly [number, number]> = [
  [-14.2, 0.35],
  [-11.8, -0.32],
  [11.4, -0.32],
  [14.2, 0.35],
  [14.2, 0.85],
  [-14.2, 0.85],
];

/** WWII 118 m merchant cargo ship broadside hull profile (bow facing right +59 m, stern -59 m). */
const MERCHANT_HULL: ReadonlyArray<readonly [number, number]> = [
  [-59.0, -4.8], // Cruiser stern
  [-57.5, -6.4], // Poop deck aft
  [-45.0, -6.1], // Poop break
  [-44.0, -4.6], // Aft well deck
  [41.0, -4.6], // Forward well deck
  [42.5, -6.8], // Forecastle break
  [57.8, -7.6], // Raked forecastle bow
  [59.0, -5.8],
  [55.2, 0.9], // Bow waterline
  [-56.8, 0.9], // Stern waterline
];

interface Paint {
  readonly sky: CanvasGradient;
  readonly horizonMist: CanvasGradient;
  readonly moon: HTMLCanvasElement;
  readonly periscope: ReturnType<typeof moonPlacement>;
  readonly submarine: ReturnType<typeof moonPlacement>;
  readonly deepSea: CanvasGradient;
}

export class TitleBackdrop implements Disposable {
  readonly #canvas: HTMLCanvasElement;
  readonly #host: Window;
  readonly #ctx: CanvasRenderingContext2D | null;
  readonly #reducedMotion: boolean;
  #view: TitleBackdropView;
  #width = 0;
  #height = 0;
  #frame = 0;
  #startMs = -1;
  #paused = false;
  #disposed = false;
  #clouds: HTMLCanvasElement | null = null;
  #paint: Paint | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    host: Window,
    reducedMotion: boolean,
    initialView: TitleBackdropView = 'submarine',
  ) {
    this.#canvas = canvas;
    this.#host = host;
    this.#reducedMotion = reducedMotion;
    this.#view = initialView;
    this.#ctx = canvas.getContext('2d', { alpha: false });
    if (!this.#ctx) return;
    host.addEventListener('resize', this.#onResize);
    host.document.addEventListener('visibilitychange', this.#onVisibility);
    this.#onResize();
    if (this.#reducedMotion) {
      this.#draw(8.4);
    } else {
      this.#frame = host.requestAnimationFrame(this.#onFrame);
    }
  }

  /** Switches between the periscope merchant hunt view and the Type VIIC submarine view. */
  setView(view: TitleBackdropView): void {
    if (this.#disposed || this.#view === view) return;
    this.#view = view;
    if (this.#reducedMotion) this.#draw(8.4);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#host.removeEventListener('resize', this.#onResize);
    this.#host.document.removeEventListener('visibilitychange', this.#onVisibility);
    if (this.#frame !== 0) this.#host.cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#clouds = null;
  }

  readonly #onVisibility = (): void => {
    if (this.#disposed) return;
    this.#paused = this.#host.document.hidden;
    if (this.#paused && this.#frame !== 0) {
      this.#host.cancelAnimationFrame(this.#frame);
      this.#frame = 0;
    } else if (!this.#paused && !this.#reducedMotion && this.#frame === 0) {
      this.#frame = this.#host.requestAnimationFrame(this.#onFrame);
    }
  };

  readonly #onResize = (): void => {
    const ctx = this.#ctx;
    if (!ctx || this.#disposed) return;
    const ratio = Math.min(MAX_PIXEL_RATIO, this.#host.devicePixelRatio || 1);
    const width = Math.max(1, Math.round((this.#canvas.clientWidth || 1280) * ratio));
    const height = Math.max(1, Math.round((this.#canvas.clientHeight || 720) * ratio));
    if (width === this.#width && height === this.#height) return;
    this.#width = width;
    this.#height = height;
    this.#canvas.width = width;
    this.#canvas.height = height;

    const horizon = height * HORIZON;
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#030919');
    sky.addColorStop(0.56, '#102038');
    sky.addColorStop(1, '#31475f');

    const horizonMist = ctx.createLinearGradient(
      0,
      horizon - height * 0.12,
      0,
      horizon + height * 0.08,
    );
    horizonMist.addColorStop(0, 'rgba(116, 134, 144, 0)');
    horizonMist.addColorStop(0.55, 'rgba(117, 153, 182, 0.21)');
    horizonMist.addColorStop(1, 'rgba(64, 84, 96, 0)');

    const deepSea = ctx.createLinearGradient(0, horizon, 0, height);
    deepSea.addColorStop(0, '#253844');
    deepSea.addColorStop(0.42, '#182833');
    deepSea.addColorStop(1, '#0d171e');

    this.#paint = {
      sky,
      horizonMist,
      deepSea,
      moon: this.#paint?.moon ?? this.#buildMoon(),
      periscope: moonPlacement(width, height, 'periscope'),
      submarine: moonPlacement(width, height, 'submarine'),
    };
    this.#clouds = this.#buildClouds(width, Math.round(horizon));
    if (this.#reducedMotion) this.#draw(8.4);
  };

  /** Bake the halo, disc and mottled surface once for both views. */
  #buildMoon(): HTMLCanvasElement {
    const canvas = this.#host.document.createElement('canvas');
    canvas.width = canvas.height = 768;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.translate(384, 384);
    const halo = ctx.createRadialGradient(0, 0, 48, 0, 0, 384);
    halo.addColorStop(0, '#a7cfffbe');
    halo.addColorStop(0.045, '#91c0f58a');
    halo.addColorStop(0.28, '#81b2e969');
    halo.addColorStop(1, '#5785c000');
    ctx.fillStyle = halo;
    ctx.fillRect(-384, -384, 768, 768);
    const disc = this.#host.document.createElement('canvas');
    disc.width = disc.height = MOON_SIZE;
    const surface = disc.getContext('2d');
    if (!surface) return canvas;
    const pixels = surface.createImageData(MOON_SIZE, MOON_SIZE);
    pixels.data.set(moonPixels());
    surface.putImageData(pixels, 0, 0);
    ctx.drawImage(disc, -48, -48, 96, 96);
    return canvas;
  }

  #buildClouds(width: number, height: number): HTMLCanvasElement | null {
    const canvas = this.#host.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    for (let i = 0; i < 72; i++) {
      const x = hash01(i * 13 + 1) * width;
      const y = Math.pow(hash01(i * 17 + 2), 1.45) * height * 0.94;
      const r = (0.06 + 0.14 * hash01(i * 19 + 3)) * width * (0.45 + y / height);
      const shade = Math.round(1 + 12 * hash01(i * 23 + 4));
      for (const offset of [0, -width, width]) {
        const g = ctx.createRadialGradient(x + offset, y, 0, x + offset, y, r);
        g.addColorStop(0, `rgba(${shade}, ${shade + 9}, ${shade + 14}, 0.46)`);
        g.addColorStop(1, `rgba(${shade}, ${shade + 9}, ${shade + 14}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(x + offset, y, r, r * 0.28, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return canvas;
  }

  readonly #onFrame = (timeMs: number): void => {
    this.#frame = 0;
    if (this.#disposed || this.#paused) return;
    if (this.#startMs < 0) this.#startMs = timeMs;
    this.#draw(8.4 + (timeMs - this.#startMs) / 1000);
    if (!this.#reducedMotion) this.#frame = this.#host.requestAnimationFrame(this.#onFrame);
  };

  #draw(t: number): void {
    const ctx = this.#ctx;
    const paint = this.#paint;
    if (!ctx || !paint) return;
    const w = this.#width;
    const h = this.#height;
    const horizon = h * (this.#view === 'periscope' ? 0.5 : HORIZON);
    const aspect = w / Math.max(1, h);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = paint.sky;
    ctx.fillRect(0, 0, w, horizon + 2);

    ctx.fillStyle = '#bedaf3';
    for (let i = 0; i < 145; i++) {
      ctx.globalAlpha = 0.12 + hash01(i * 41) * 0.55;
      ctx.fillRect(w * hash01(i * 7), horizon * 0.81 * hash01(i * 13), 1.3, 1.3);
    }
    const moon = paint[this.#view];
    const radius = moon.radius * 8;
    ctx.globalAlpha = 1;
    ctx.drawImage(paint.moon, moon.x - radius, moon.y - radius, radius * 2, radius * 2);

    if (this.#clouds) {
      const scroll = (t * w * 0.0045) % w;
      ctx.globalAlpha = 0.44;
      ctx.drawImage(this.#clouds, -scroll, 0);
      ctx.drawImage(this.#clouds, w - scroll, 0);
      ctx.globalAlpha = 0.26;
      const slow = (t * w * 0.002) % w;
      ctx.drawImage(this.#clouds, slow, h * 0.03);
      ctx.drawImage(this.#clouds, slow - w, h * 0.03);
    }

    // Deep sea base and horizon mist.
    ctx.globalAlpha = 1;
    ctx.fillStyle = paint.deepSea;
    ctx.fillRect(0, horizon, w, h - horizon);
    ctx.fillStyle = paint.horizonMist;
    ctx.fillRect(0, horizon - h * 0.12, w, h * 0.2);

    const scope = this.#view === 'periscope';
    if (scope) {
      this.#drawMerchantShip(ctx, t, w, h, horizon);
    }
    this.#drawSeaLayer(ctx, 0, t, w, h);
    this.#drawSeaLayer(ctx, 1, t, w, h);
    this.#drawSeaLayer(ctx, 2, t, w, h);
    this.#drawSeaGlint(ctx, moon.x, t, w, h, horizon);
    if (!scope) {
      this.#drawTypeVIIC(ctx, t, w, h, aspect);
      this.#drawRain(ctx, t, w, h);
    }

    ctx.globalAlpha = 1;
  }

  #drawMerchantShip(
    ctx: CanvasRenderingContext2D,
    t: number,
    w: number,
    h: number,
    horizon: number,
  ): void {
    const minDim = Math.min(w, h);
    const scale = (minDim * 0.64) / 118;
    const motion = this.#reducedMotion ? 0 : 1;
    const cx = w * 0.5 + Math.sin(t * 0.15) * minDim * 0.012 * motion;
    const cy = horizon + h * 0.004 + Math.sin(t * 0.62) * h * 0.0022 * motion;
    const pitch = Math.sin(t * 0.48) * 0.01 * motion;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(pitch);
    ctx.scale(scale, scale);

    // Subtle coal smoke drifting aft from the funnel (-x direction).
    for (let i = 0; i < 12; i++) {
      const p = (((i / 12 + t * 0.09 * motion) % 1) + 1) % 1;
      const sx = -6 - p * 46;
      const sy = -20.5 - p * 12 - Math.sin(p * 4 + t * 0.7) * 1.4;
      const sr = 2.6 + p * 8.5;
      ctx.fillStyle = 'rgba(46, 56, 64, 0.24)';
      ctx.globalAlpha = Math.sin(p * Math.PI) * 0.72;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    // Hull silhouette.
    ctx.fillStyle = '#1b242c';
    tracePolygon(ctx, MERCHANT_HULL);
    ctx.fill();

    // Midships superstructure, bridge house, funnel and cargo derrick masts.
    ctx.fillStyle = '#243039';
    ctx.fillRect(-15, -10.5, 31, 6.2); // Deckhouse
    ctx.fillRect(3, -14.2, 11, 4.2); // Wheelhouse & bridge
    ctx.fillStyle = '#182128';
    ctx.fillRect(-8.5, -19.6, 4.6, 9.5); // Funnel
    // Foremast & mainmast with crosstrees.
    ctx.fillRect(26.5, -27.0, 1.1, 22.5);
    ctx.fillRect(-27.2, -26.2, 1.1, 21.8);
    ctx.fillRect(23.5, -19.5, 7.0, 0.8);
    ctx.fillRect(-30.0, -18.8, 6.8, 0.8);

    // Moonlit top edge on superstructure and sheer line.
    ctx.strokeStyle = '#6f828d';
    ctx.lineWidth = 0.45;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.moveTo(-57.5, -6.4);
    ctx.lineTo(-45.0, -6.1);
    ctx.lineTo(42.5, -6.8);
    ctx.lineTo(57.8, -7.6);
    ctx.stroke();

    ctx.restore();
  }

  #drawSeaLayer(
    ctx: CanvasRenderingContext2D,
    layer: number,
    t: number,
    w: number,
    h: number,
  ): void {
    const spec = SEA_LAYERS[layer] ?? SEA_LAYERS[0];
    const steps = 56;
    ctx.globalAlpha = 1;
    ctx.fillStyle = spec.colour;
    ctx.beginPath();
    ctx.moveTo(-20, h + 20);
    ctx.lineTo(-20, (spec.base + swell(layer, 0, t)) * h);
    for (let i = 0; i <= steps; i++) {
      const x01 = i / steps;
      ctx.lineTo(x01 * w, (spec.base + swell(layer, x01, t)) * h);
    }
    ctx.lineTo(w + 20, (spec.base + swell(layer, 1, t)) * h);
    ctx.lineTo(w + 20, h + 20);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#9db4bd';
    ctx.lineWidth = Math.max(1, h * 0.0014);
    ctx.globalAlpha = spec.crestAlpha;
    ctx.stroke();
  }

  #drawSeaGlint(
    ctx: CanvasRenderingContext2D,
    breakX: number,
    t: number,
    w: number,
    h: number,
    horizon: number,
  ): void {
    ctx.fillStyle = '#b7dcff';
    const size = Math.min(w, h);
    for (let i = 0; i < 380; i++) {
      const depth = hash01(i * 31 + 7);
      const y = horizon + h * 0.018 + depth * depth * h * 0.49;
      const spread = size * (0.04 + depth * 0.13);
      const offset = (hash01(i * 37 + 5) - 0.5) * 2;
      const x = breakX + offset * spread + Math.sin(t * 0.55 + i) * size * 0.009;
      const shimmer = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * (1.2 + hash01(i) * 1.8) + i * 1.7));
      ctx.globalAlpha = shimmer * (0.42 - depth * 0.19) * (1 - Math.abs(offset));
      const width = size * (0.008 + depth * 0.055);
      ctx.fillRect(x - width / 2, y, width, Math.max(1, size * 0.0025));
    }
  }

  #drawTypeVIIC(
    ctx: CanvasRenderingContext2D,
    t: number,
    w: number,
    h: number,
    aspect: number,
  ): void {
    const subX01 = aspect < 0.85 ? 0.54 : 0.66;
    const lengthFraction = aspect < 0.85 ? 0.78 : Math.min(0.52, 0.44 + (1.78 - aspect) * 0.08);
    const scale = (w * lengthFraction) / 67.1; // pixels per metre
    const boatLayer = SEA_LAYERS[BOAT_LAYER_INDEX];
    const baseY = (boatLayer.base + swell(BOAT_LAYER_INDEX, subX01, t)) * h;
    const slope =
      (swell(BOAT_LAYER_INDEX, subX01 + 0.045, t) - swell(BOAT_LAYER_INDEX, subX01 - 0.045, t)) * h;
    const pitch = Math.atan2(slope, w * 0.09) * 0.65;

    ctx.save();
    ctx.translate(subX01 * w, baseY + Math.sin(t * 0.75) * h * 0.002);
    ctx.rotate(pitch + 0.004 * Math.sin(t * 0.48));
    ctx.scale(scale, scale);

    // Main Type VIIC hull casing and Turm 0 conning tower.
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#18232b';
    tracePolygon(ctx, HULL_CASING);
    ctx.fill();

    tracePolygon(ctx, CONNING_TOWER);
    ctx.fill();

    // External saddle ballast tank shoulder along the waterline.
    ctx.fillStyle = '#23323c';
    tracePolygon(ctx, SADDLE_TANK_SHOULDER);
    ctx.fill();

    // Net cutter at the raked bow tip.
    ctx.fillStyle = '#18232b';
    ctx.beginPath();
    ctx.moveTo(-33.55, -2.75);
    ctx.lineTo(-34.15, -3.15);
    ctx.lineTo(-33.95, -2.25);
    ctx.lineTo(-33.3, -2.05);
    ctx.closePath();
    ctx.fill();

    // 8.8 cm SK C/35 deck gun forward of the tower (x ≈ -11 m).
    ctx.fillRect(-11.8, -2.25, 1.45, 1.15); // pedestal + breech
    ctx.fillRect(-15.9, -2.08, 4.3, 0.24); // barrel
    ctx.fillRect(-11.4, -2.65, 0.32, 0.45); // sight stanchion

    // 2 cm C/30 flak on the aft Wintergarten platform (x ≈ +3.9 m).
    ctx.fillRect(3.45, -4.3, 0.55, 0.8);
    ctx.fillRect(3.6, -4.45, 1.95, 0.18);

    // Attack periscope & sky periscope raised from the tower.
    ctx.fillRect(-1.75, -8.1, 0.28, 3.25);
    ctx.fillRect(-2.1, -8.15, 0.55, 0.22); // attack scope head
    ctx.fillRect(-0.25, -6.95, 0.34, 2.1);

    // Jumping wires (bow -> bridge -> stern) and deck handrail stanchions.
    ctx.strokeStyle = '#32444f';
    ctx.lineWidth = 0.14;
    ctx.beginPath();
    ctx.moveTo(-33.4, -2.85);
    ctx.lineTo(-4.35, -5.2);
    ctx.lineTo(-1.75, -5.35);
    ctx.moveTo(1.7, -4.95);
    ctx.lineTo(32.8, -1.1);
    ctx.stroke();

    // Silver rim catching wet upper plating and tower edges.
    ctx.strokeStyle = '#8fa6b0';
    ctx.lineWidth = 0.24;
    ctx.globalAlpha = 0.65;
    ctx.beginPath();
    ctx.moveTo(-33.55, -2.75);
    ctx.lineTo(-29.0, -2.35);
    ctx.lineTo(-20.0, -1.55);
    ctx.lineTo(-8.0, -1.15);
    ctx.lineTo(-5.7, -1.15);
    ctx.lineTo(-4.3, -4.86);
    ctx.lineTo(1.6, -4.86);
    ctx.moveTo(2.35, -3.62);
    ctx.lineTo(5.45, -3.55);
    ctx.moveTo(6.1, -1.15);
    ctx.lineTo(33.36, -0.96);
    ctx.stroke();

    // Convincing bow foam & saddle-tank waterline wash.
    ctx.fillStyle = '#c0cfd4';
    ctx.globalAlpha = 0.32 + 0.08 * Math.sin(t * 1.4);
    ctx.beginPath();
    ctx.ellipse(-30.5, 0.25, 4.2 + Math.sin(t * 1.7) * 0.5, 0.56, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.2;
    ctx.beginPath();
    ctx.ellipse(2.0, 0.42, 16.5, 0.38, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  #drawRain(ctx: CanvasRenderingContext2D, t: number, w: number, h: number): void {
    ctx.strokeStyle = '#a4b7bf';
    ctx.lineWidth = Math.max(1, h * 0.001);
    ctx.globalAlpha = 0.11;
    ctx.beginPath();
    const len = h * 0.04;
    for (let i = 0; i < RAIN_STREAKS; i++) {
      const speed = 0.8 + hash01(i * 41 + 9) * 0.5;
      const y = ((hash01(i * 43 + 1) + t * speed * 0.75) % 1) * (h * 0.85) - len;
      const x = (hash01(i * 47 + 3) * 1.2 - 0.1) * w + (y / h) * w * 0.1;
      ctx.moveTo(x, y);
      ctx.lineTo(x + len * 0.22, y + len);
    }
    ctx.stroke();
  }
}

function tracePolygon(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<readonly [number, number]>,
): void {
  ctx.beginPath();
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt) continue;
    if (i === 0) ctx.moveTo(pt[0], pt[1]);
    else ctx.lineTo(pt[0], pt[1]);
  }
  ctx.closePath();
}
