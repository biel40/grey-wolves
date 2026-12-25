import type { ImpactAudioCategoryStatus } from '../audio/impactAudioController.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type {
  ImpactDiagnostics,
  ImpactInspectView,
  ImpactTestKind,
} from '../core/navalImpactRegistry.ts';
import { GRAPHICS_QUALITIES, type GraphicsQuality } from '../core/visualSettings.ts';
import { t } from '../i18n/index.ts';
import { getSubmarineSubsystems } from '../simulation/submarineDamage.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';
import type { StationId } from './stations.ts';
import { mpsToKnots } from './units.ts';
import './impactTestPanel.css';

export interface ImpactTestPanelControls {
  trigger(kind: ImpactTestKind): void;
  clear(): void;
  inspect(view: ImpactInspectView): void;
  quality(): GraphicsQuality;
  setQuality(quality: GraphicsQuality): void;
  perspective(): string;
  diagnostics(): ImpactDiagnostics;
  audioStatus(): readonly ImpactAudioCategoryStatus[];
  /** Optional simulation bridge for live hydrodynamic blast, depth, salvo & camera tests. */
  issue?(command: Command): void;
  snapshot?(): SimulationSnapshot;
  selectStation?(station: StationId): void;
  cycleExternalCamera?(): void;
  cameraMode?(): string;
}

const REFRESH_S = 0.15;

/**
 * Development-only Naval Impact & Underwater Blast Hydrodynamics Lab (`?impacttest` / `?blasttest`).
 *
 * Supports:
 * - Immediate visual/audio archetype testing (shell hits, water columns, near-miss, underwater)
 * - Live simulation underwater explosions by direction, intensity, distance, depth & consecutive salvo
 * - Submarine stopped/moving & surface/periscope/submerged depth controls
 * - Camera perspective switching (Orbit, Chase, Free Roam, Periscope, Bridge, Interior) & Quality
 * - Real-time hydrodynamic displacement, rotation, impulse, damage & recovery telemetry
 *
 * Lazily imported strictly under `import.meta.env.DEV` so production builds omit it completely.
 */
export class ImpactTestPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #controls: ImpactTestPanelControls;
  readonly #status: HTMLPreElement;
  readonly #intensitySelect: HTMLSelectElement | null;
  readonly #rangeSelect: HTMLSelectElement | null;
  readonly #onAction?: () => void;
  #elapsedS = REFRESH_S;
  #lastTriggered = '—';

  constructor(container: HTMLElement, controls: ImpactTestPanelControls, onAction?: () => void) {
    this.#controls = controls;
    if (onAction) this.#onAction = onAction;

    const qualities = GRAPHICS_QUALITIES.map(
      (q) => `<option value="${q}">${t(`quality.${q}`)}</option>`,
    ).join('');

    const simControlsHtml = controls.issue
      ? `
        <div class="impact-test-panel__section">Underwater Blast Hydrodynamics (Sim)</div>
        <label>Intensity
          <select data-blast-intensity>
            <option value="0.55">Light (0.55×)</option>
            <option value="1.0" selected>Standard (1.0×)</option>
            <option value="1.55">Heavy (1.55×)</option>
            <option value="2.0">Extreme (2.0×)</option>
          </select>
        </label>
        <label>Distance
          <select data-blast-range>
            <option value="12">Close (12 m · Heavy dmg)</option>
            <option value="20" selected>Near (20 m · Moderate)</option>
            <option value="38">Medium (38 m · Light)</option>
            <option value="58">Stand-off (58 m · Push only)</option>
          </select>
        </label>
        <div class="impact-test-panel__grid3">
          <button type="button" data-blast-dir="bow">Bow 0°</button>
          <button type="button" data-blast-dir="stbdBow">StbdBow 45°</button>
          <button type="button" data-blast-dir="stbd">Stbd 90°</button>
          <button type="button" data-blast-dir="port">Port 270°</button>
          <button type="button" data-blast-dir="stern">Stern 180°</button>
          <button type="button" data-blast-dir="above">Above -10m</button>
          <button type="button" data-blast-dir="below">Below +12m</button>
          <button type="button" data-blast-salvo="rapid">3× Rapid</button>
          <button type="button" data-blast-salvo="stick">5× Stick</button>
        </div>
        <div class="impact-test-panel__row">
          <button type="button" data-blast-depth="18">Shallow 18m</button>
          <button type="button" data-blast-depth="42">Mid 42m</button>
          <button type="button" data-blast-depth="85">Deep 85m</button>
        </div>
        <div class="impact-test-panel__section">Submarine State &amp; Perspectives</div>
        <div class="impact-test-panel__grid3">
          <button type="button" data-sub-state="stop">Stop 0 kn</button>
          <button type="button" data-sub-state="slow">Ahead 1/3</button>
          <button type="button" data-sub-state="full">Ahead Full</button>
          <button type="button" data-sub-state="peri">Peri 13m</button>
          <button type="button" data-sub-state="dive">Dive 32m</button>
          <button type="button" data-sub-state="repair">Repair All</button>
        </div>
        <div class="impact-test-panel__grid3">
          <button type="button" data-cam-persp="orbit">Orbit</button>
          <button type="button" data-cam-persp="chase">Chase</button>
          <button type="button" data-cam-persp="free">Free</button>
          <button type="button" data-cam-persp="periscope">Periscope</button>
          <button type="button" data-cam-persp="bridge">Bridge</button>
          <button type="button" data-cam-persp="interior">Interior</button>
        </div>`
      : '';

    this.element = fromTemplate<HTMLElement>(`
      <aside class="impact-test-panel" data-testid="impact-test-panel" aria-label="Naval Impact Audiovisual Lab (dev)">
        <header>Impact &amp; Blast Lab <span>dev</span></header>
        <div class="impact-test-panel__section">Direct &amp; Surface Impacts</div>
        <div class="impact-test-panel__grid">
          <button type="button" data-impact="lightHull">Light Hull Hit</button>
          <button type="button" data-impact="heavyHull">Heavy Hull Hit</button>
          <button type="button" data-impact="deck">Deck / Tower Hit</button>
          <button type="button" data-impact="water">Water Impact</button>
          <button type="button" data-impact="nearMiss">Near-Miss Blast</button>
          <button type="button" data-impact="underwater">Underwater Blast</button>
        </div>
        ${simControlsHtml}
        <div class="impact-test-panel__section">Inspect &amp; Quality</div>
        <div class="impact-test-panel__row">
          <button type="button" data-view="closeup">Hull</button>
          <button type="button" data-view="deck">Deck</button>
          <button type="button" data-view="waterline">Sea</button>
          <button type="button" data-view="underwater">Under</button>
          <button type="button" data-view="orbit">Orbit</button>
        </div>
        <label>Quality <select data-impact-quality>${qualities}</select></label>
        <button type="button" data-impact-clear>Clear FX &amp; Preview Scars</button>
        <pre data-impact-status></pre>
      </aside>`);

    container.append(this.element);

    const el = this.element;
    this.#status = requireElement(el, '[data-impact-status]', HTMLPreElement);
    const qualitySelect = requireElement(el, '[data-impact-quality]', HTMLSelectElement);
    qualitySelect.value = controls.quality();
    this.#intensitySelect = el.querySelector<HTMLSelectElement>('[data-blast-intensity]');
    this.#rangeSelect = el.querySelector<HTMLSelectElement>('[data-blast-range]');

    const triggerKinds: readonly ImpactTestKind[] = [
      'lightHull',
      'heavyHull',
      'deck',
      'water',
      'nearMiss',
      'underwater',
    ];
    for (const kind of triggerKinds) {
      const btn = requireElement(el, `[data-impact="${kind}"]`, HTMLButtonElement);
      this.#bag.listen(btn, 'click', () => {
        this.#lastTriggered = kind;
        this.#controls.trigger(kind);
        this.#refresh();
        this.#onAction?.();
      });
    }

    const views: readonly ImpactInspectView[] = [
      'closeup',
      'deck',
      'waterline',
      'underwater',
      'orbit',
    ];
    for (const view of views) {
      const btn = requireElement(el, `[data-view="${view}"]`, HTMLButtonElement);
      this.#bag.listen(btn, 'click', () => {
        this.#controls.inspect(view);
        this.#refresh();
        this.#onAction?.();
      });
    }

    if (controls.issue) {
      this.#bindSimControls(el, controls);
    }

    const clearBtn = requireElement(el, '[data-impact-clear]', HTMLButtonElement);
    this.#bag.listen(clearBtn, 'click', () => {
      this.#lastTriggered = 'cleared';
      this.#controls.clear();
      this.#refresh();
      this.#onAction?.();
    });

    this.#bag.listen(qualitySelect, 'change', () => {
      this.#controls.setQuality(qualitySelect.value as GraphicsQuality);
      this.#refresh();
      this.#onAction?.();
    });

    this.#bag.listen(el, 'keydown', (event) => event.stopPropagation());
    this.#refresh();
  }

  update(frameDtS: number): void {
    this.#elapsedS += frameDtS;
    if (this.#elapsedS < REFRESH_S) return;
    this.#elapsedS = 0;
    this.#refresh();
  }

  dispose(): void {
    this.#bag.dispose();
    this.element.remove();
  }

  #bindSimControls(el: HTMLElement, controls: ImpactTestPanelControls): void {
    const issue = controls.issue!;
    const readIntensity = (): number => Number(this.#intensitySelect?.value ?? '1.0') || 1.0;
    const readRange = (): number => Number(this.#rangeSelect?.value ?? '20') || 20;

    const dirSpecs: Readonly<
      Record<string, { readonly bearingRelDeg: number; readonly depthOffsetM: number }>
    > = {
      bow: { bearingRelDeg: 0, depthOffsetM: 0 },
      stbdBow: { bearingRelDeg: 45, depthOffsetM: -3 },
      stbd: { bearingRelDeg: 90, depthOffsetM: 0 },
      port: { bearingRelDeg: 270, depthOffsetM: 0 },
      stern: { bearingRelDeg: 180, depthOffsetM: 2 },
      above: { bearingRelDeg: 85, depthOffsetM: -10 },
      below: { bearingRelDeg: 95, depthOffsetM: 12 },
    };

    for (const [key, spec] of Object.entries(dirSpecs)) {
      const btn = el.querySelector<HTMLButtonElement>(`[data-blast-dir="${key}"]`);
      if (!btn) continue;
      this.#bag.listen(btn, 'click', () => {
        const intensity = readIntensity();
        const offsetM = readRange();
        this.#lastTriggered = `blast:${key}(${offsetM}m,${intensity}x)`;
        issue({
          type: 'debugDepthCharge',
          action: 'detonateNear',
          bearingRelDeg: spec.bearingRelDeg,
          offsetM,
          depthOffsetM: spec.depthOffsetM,
          intensity,
        });
        this.#refresh();
        this.#onAction?.();
      });
    }

    for (const kind of ['rapid', 'stick'] as const) {
      const btn = el.querySelector<HTMLButtonElement>(`[data-blast-salvo="${kind}"]`);
      if (!btn) continue;
      this.#bag.listen(btn, 'click', () => {
        const intensity = readIntensity();
        const offsetM = readRange();
        this.#lastTriggered = `salvo:${kind}(${intensity}x)`;
        issue({
          type: 'debugDepthCharge',
          action: 'detonateSalvo',
          bearingRelDeg: 80,
          offsetM,
          depthOffsetM: -3,
          salvoCount: kind === 'rapid' ? 3 : 5,
          salvoIntervalS: kind === 'rapid' ? 0.4 : 0.8,
          intensity,
        });
        this.#refresh();
        this.#onAction?.();
      });
    }

    for (const depthM of [18, 42, 85]) {
      const btn = el.querySelector<HTMLButtonElement>(`[data-blast-depth="${depthM}"]`);
      if (!btn) continue;
      this.#bag.listen(btn, 'click', () => {
        const intensity = readIntensity();
        const offsetM = readRange();
        this.#lastTriggered = `blast@${depthM}m(${intensity}x)`;
        issue({
          type: 'debugDepthCharge',
          action: 'detonateNear',
          bearingRelDeg: 90,
          offsetM,
          triggerDepthM: depthM,
          intensity,
        });
        this.#refresh();
        this.#onAction?.();
      });
    }

    const subActions: Readonly<Record<string, () => void>> = {
      stop: () => issue({ type: 'setEngineOrder', order: 'allStop' }),
      slow: () => issue({ type: 'setEngineOrder', order: 'aheadOneThird' }),
      full: () => issue({ type: 'setEngineOrder', order: 'aheadFull' }),
      peri: () => {
        issue({ type: 'setDepth', depthM: 13 });
        issue({ type: 'setPeriscope', raised: true });
      },
      dive: () => issue({ type: 'setDepth', depthM: 32, emergency: true }),
      repair: () => issue({ type: 'debugSubmarineDamage', action: 'repairAll' }),
    };
    for (const [key, fn] of Object.entries(subActions)) {
      const btn = el.querySelector<HTMLButtonElement>(`[data-sub-state="${key}"]`);
      if (!btn) continue;
      this.#bag.listen(btn, 'click', () => {
        this.#lastTriggered = `sub:${key}`;
        fn();
        this.#refresh();
        this.#onAction?.();
      });
    }

    const camActions: Readonly<Record<string, () => void>> = {
      orbit: () => {
        controls.selectStation?.('command');
        if (controls.cameraMode?.() === 'chase') controls.cycleExternalCamera?.();
      },
      chase: () => {
        controls.selectStation?.('command');
        if (controls.cameraMode?.() !== 'chase') controls.cycleExternalCamera?.();
      },
      free: () => controls.selectStation?.('external'),
      periscope: () => {
        issue({ type: 'setPeriscope', raised: true });
        controls.selectStation?.('periscope');
      },
      bridge: () => controls.selectStation?.('bridge'),
      interior: () => controls.selectStation?.('damage'),
    };
    for (const [key, fn] of Object.entries(camActions)) {
      const btn = el.querySelector<HTMLButtonElement>(`[data-cam-persp="${key}"]`);
      if (!btn) continue;
      this.#bag.listen(btn, 'click', () => {
        this.#lastTriggered = `cam:${key}`;
        fn();
        this.#refresh();
        this.#onAction?.();
      });
    }
  }

  #refresh(): void {
    const d = this.#controls.diagnostics();
    const audio = this.#controls.audioStatus();
    const snap = this.#controls.snapshot?.();
    const hydroLines: string[] = [];
    if (snap) {
      const sub = snap.submarine;
      const b = sub.blastDynamics;
      const subs = getSubmarineSubsystems(sub.damage);
      const hullPct = Math.round((sub.pressure?.hullIntegrity ?? 1) * 100);
      const floodPct = Math.round((sub.pressure?.flooding ?? 0) * 100);
      const totalRoll = sub.dive.rollDeg + (b?.rollDeg ?? 0);
      const totalPitch = sub.dive.pitchDeg + (b?.pitchDeg ?? 0);
      hydroLines.push(
        `Sub: ${mpsToKnots(sub.speedMps).toFixed(1)}kn · depth ${sub.depthM.toFixed(1)}m · hdg ${sub.headingDeg.toFixed(1)}°`,
        `Recovery: ${b?.phase ?? 'idle'} (#${b?.totalBlastCount ?? 0}) · imp ${Math.round((b?.lastImpulseIntensity ?? 0) * 100)}% · vib ${Math.round((b?.structuralVibration ?? 0) * 100)}%`,
        `Disp: ${(b?.episodeDisplacementM ?? 0).toFixed(2)}m · v(${(b?.surgeVelMps ?? 0).toFixed(2)}, ${(b?.swayVelMps ?? 0).toFixed(2)}, ${(b?.heaveDriftVelMps ?? 0).toFixed(2)})`,
        `Rot: roll ${totalRoll.toFixed(1)}° (pk ${(b?.peakRollDeg ?? 0).toFixed(1)}°) · pitch ${totalPitch.toFixed(1)}° (pk ${(b?.peakPitchDeg ?? 0).toFixed(1)}°) · yaw ${(b?.yawRateDegPerS ?? 0).toFixed(2)}°/s`,
        `AutoSupp: hdg ${Math.round((b?.headingSuppression ?? 0) * 100)}% · depth ${Math.round((b?.depthSuppression ?? 0) * 100)}%`,
        `Damage: hull ${hullPct}% · flood ${floodPct}% · elec ${subs.electricalSystems.status} · flick ${(sub.damage?.instrumentFlickerS ?? 0).toFixed(1)}s`,
      );
    }
    const audioLines = audio.map((c) => {
      const state =
        c.registeredVariants === 0
          ? 'phase2-silent'
          : `${c.loadedVariants}/${c.registeredVariants} loaded`;
      return `  ${c.id}: ${state}`;
    });
    const extTex = d.textureCategories.filter((c) => c.loadedExternal).length;
    setText(
      this.#status,
      [
        `Last: ${this.#lastTriggered} | View: ${this.#controls.perspective()} (${this.#controls.cameraMode?.() ?? '—'})`,
        ...hydroLines,
        `FX: surf=${d.surfaceImpacts} col=${d.waterColumns} uw=${d.underwaterExplosions} frag=${d.metalFragments} scars=${d.submarineScars}`,
        `Textures: ${extTex}/${d.textureCategories.length} external (procedural fallback active)`,
        `Audio categories:`,
        ...audioLines,
      ].join('\n'),
    );
  }
}
