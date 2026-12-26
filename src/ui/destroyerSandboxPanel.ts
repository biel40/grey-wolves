import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { createConvoySandboxScenario } from '../gameplay/convoySandboxScenario.ts';
import {
  createDestroyerSandboxScenario,
  createSandboxDestroyer,
  DESTROYER_ROUTE_PRESETS,
  DESTROYER_ROUTE_PRESET_IDS,
  isDestroyerRoutePresetId,
  type DestroyerRoutePresetId,
} from '../gameplay/destroyerSandboxScenario.ts';
import {
  createPerceptionScenario,
  isPerceptionScenarioId,
  PERCEPTION_SCENARIO_LIST,
} from '../gameplay/perceptionScenarios.ts';
import type { Scenario } from '../gameplay/trainingScenario.ts';
import { RAD_TO_DEG, clamp, normalizeHeadingDeg } from '../simulation/math.ts';
import {
  componentStatus,
  deriveStructuralMetrics,
  jointZ,
  sectionBuoyancyMargin,
} from '../simulation/structuralDamage.ts';
import { vesselDamageStateOf } from '../simulation/shipStructure.ts';
import type { Command, NavalShipState, SimulationSnapshot } from '../simulation/types.ts';
import { getVesselClassConfig } from '../simulation/vesselClasses.ts';
import {
  isVesselAiState,
  VESSEL_AI_STATES,
  type VesselAiState,
  type VesselIntelEvent,
  type VesselWaypoint,
} from '../simulation/vesselAi.ts';
import {
  isPerceptionDifficultyId,
  PERCEPTION_DIFFICULTY_IDS,
  PERCEPTION_DIFFICULTY_PRESETS,
  type PerceptionDifficultyId,
  type VesselPerceptionConfig,
} from '../simulation/vesselPerception.ts';
import { setText } from './dom.ts';
import { knotsToMps, mpsToKnots } from './units.ts';

const OVERLAY_REFRESH_S = 0.1;
const MAX_VISIBLE_HISTORY = 8;

export interface DestroyerSandboxHost {
  readonly issue: (command: Command) => void;
  readonly getShipPhase: (shipId: string) => string | null;
  readonly toggleFreeRoam: () => void;
  readonly resetScenario: () => void;
  readonly inspectSection?: (shipId: string, localZ: number, underwater: boolean) => void;
  readonly loadScenario?: (scenario: Scenario) => void;
  readonly setPerceptionVizVisible?: (visible: boolean) => void;
  readonly isPerceptionVizVisible?: () => boolean;
  /** Shows markers at every ship's funnel smoke emitters (rendering inspection). */
  readonly setFunnelMarkersVisible?: (visible: boolean) => void;
}

/**
 * Development-only floating debug controls, synthetic event injector, FSM state inspector
 * and transition history overlay (`?destroyer` / `?enemysandbox`).
 * Dynamically imported strictly inside `import.meta.env.DEV` so production builds and
 * the production HUD never expose any debug information.
 */
export class DestroyerSandboxPanel implements Disposable {
  readonly element: HTMLElement;
  readonly overlayElement: HTMLPreElement;
  readonly #bag = new DisposableBag();
  readonly #host: DestroyerSandboxHost;
  #shipId: string;
  #vesselListKey = '';

  readonly #vesselSelect: HTMLSelectElement;
  readonly #stateSelect: HTMLSelectElement;
  readonly #speedInput: HTMLInputElement;
  readonly #headingInput: HTMLInputElement;
  readonly #integrityInput: HTMLInputElement;
  readonly #perceptionEnabledCheck: HTMLInputElement;
  readonly #difficultySelect: HTMLSelectElement;
  readonly #eventBearingInput: HTMLInputElement;
  readonly #eventRangeInput: HTMLInputElement;
  readonly #presetSelect: HTMLSelectElement;
  readonly #loopCheck: HTMLInputElement;
  readonly #waypointsArea: HTMLTextAreaElement;
  readonly #sectionSelect: HTMLSelectElement;
  readonly #intensityInput: HTMLInputElement;
  #sectionKey = '';

  #activePreset: DestroyerRoutePresetId = 'patrolBox';
  #elapsedS = OVERLAY_REFRESH_S;
  #syncing = false;
  #lastTelemetryKey = '';
  #lastShips: readonly NavalShipState[] = [];

  constructor(
    container: HTMLElement,
    host: DestroyerSandboxHost,
    initialShip: NavalShipState | undefined,
    initialPerception: VesselPerceptionConfig | undefined,
    onFocusBack: () => void,
  ) {
    this.#host = host;
    this.#shipId = initialShip?.id ?? 'destroyer-1';

    // 1. Live dev-only FSM state inspector & transition history overlay (top-left).
    const overlay = document.createElement('pre');
    overlay.className = 'hud-plate';
    overlay.dataset['testid'] = 'destroyer-debug-overlay';
    overlay.style.cssText =
      'position:fixed;top:4.5rem;left:0.75rem;z-index:45;margin:0;padding:0.55rem 0.75rem;min-width:21rem;max-width:26rem;font:500 0.7rem/1.36 ui-monospace,Consolas,monospace;color:#d8e2dc;pointer-events:none;white-space:pre;';
    container.append(overlay);
    this.overlayElement = overlay;
    this.#bag.add(() => overlay.remove());

    // 2. Interactive dev sandbox control panel (top-right).
    const panel = document.createElement('aside');
    panel.className = 'hud-plate';
    panel.dataset['testid'] = 'destroyer-sandbox-panel';
    panel.dataset['interactive'] = '';
    panel.style.cssText =
      'position:fixed;top:4.5rem;right:0.75rem;z-index:45;width:18.5rem;max-height:calc(100vh - 10rem);overflow-y:auto;padding:0.65rem 0.75rem;display:grid;gap:0.45rem;font:500 0.74rem/1.3 var(--font-instrument);color:var(--text);pointer-events:auto;';

    const title = document.createElement('div');
    title.className = 'engraved';
    title.textContent = 'DEV · Naval / Convoy Sandbox';
    panel.append(title);

    this.#vesselSelect = makeSelect();
    this.#vesselSelect.dataset['testid'] = 'sandbox-vessel-select';
    this.#bag.listen(this.#vesselSelect, 'change', () => {
      if (this.#syncing || !this.#vesselSelect.value) return;
      this.#shipId = this.#vesselSelect.value;
      this.#lastTelemetryKey = '';
      onFocusBack();
    });
    panel.append(field('Target Vessel', this.#vesselSelect));

    const addBtn = (
      parent: HTMLElement,
      label: string,
      onClick: () => void,
      testId?: string,
    ): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mech';
      btn.style.fontSize = '0.66rem';
      btn.textContent = label;
      if (testId) btn.dataset['testid'] = testId;
      this.#bag.listen(btn, 'click', () => {
        onClick();
        onFocusBack();
      });
      parent.append(btn);
    };

    // --- Abstract Perception, Difficulty & Deterministic Test Scenarios ---
    const percHeader = document.createElement('div');
    percHeader.style.cssText =
      'font-size:0.67rem;letter-spacing:0.06em;text-transform:uppercase;opacity:0.8;margin-top:0.05rem;';
    percHeader.textContent = 'Perception & Difficulty';
    panel.append(percHeader);

    const percToggles = document.createElement('div');
    percToggles.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.35rem;';

    const sensorLabel = document.createElement('label');
    sensorLabel.style.cssText = 'display:flex;align-items:center;gap:0.35rem;font-size:0.69rem;';
    this.#perceptionEnabledCheck = document.createElement('input');
    this.#perceptionEnabledCheck.type = 'checkbox';
    this.#perceptionEnabledCheck.dataset['testid'] = 'perception-enabled-toggle';
    this.#perceptionEnabledCheck.checked = initialPerception?.enabled ?? false;
    this.#bag.listen(this.#perceptionEnabledCheck, 'change', () => {
      this.#host.issue({
        type: 'setPerceptionConfig',
        enabled: this.#perceptionEnabledCheck.checked,
      });
      onFocusBack();
    });
    sensorLabel.append(this.#perceptionEnabledCheck, document.createTextNode('Sensors Active'));

    const vizLabel = document.createElement('label');
    vizLabel.style.cssText = 'display:flex;align-items:center;gap:0.35rem;font-size:0.69rem;';
    const vizCheck = document.createElement('input');
    vizCheck.type = 'checkbox';
    vizCheck.dataset['testid'] = 'perception-viz-toggle';
    vizCheck.checked = host.isPerceptionVizVisible?.() ?? true;
    this.#bag.listen(vizCheck, 'change', () => {
      this.#host.setPerceptionVizVisible?.(vizCheck.checked);
      onFocusBack();
    });
    vizLabel.append(vizCheck, document.createTextNode('3D Debug Rings'));
    percToggles.append(sensorLabel, vizLabel);
    panel.append(percToggles);

    this.#difficultySelect = makeSelect();
    this.#difficultySelect.dataset['testid'] = 'perception-difficulty-select';
    for (const id of PERCEPTION_DIFFICULTY_IDS) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = PERCEPTION_DIFFICULTY_PRESETS[id].label;
      if (id === (initialPerception?.difficulty ?? 'standard')) opt.selected = true;
      this.#difficultySelect.append(opt);
    }
    this.#bag.listen(this.#difficultySelect, 'change', () => {
      const val = this.#difficultySelect.value;
      if (isPerceptionDifficultyId(val)) {
        this.#host.issue({ type: 'setPerceptionConfig', difficulty: val });
      }
      onFocusBack();
    });
    panel.append(field('Perception Difficulty', this.#difficultySelect));

    if (host.loadScenario) {
      const loadScenario = host.loadScenario;
      const scenRow = document.createElement('div');
      scenRow.style.cssText =
        'display:grid;grid-template-columns:1fr auto;gap:0.28rem;align-items:end;';
      const scenSelect = makeSelect();
      scenSelect.dataset['testid'] = 'perception-scenario-select';
      for (const meta of PERCEPTION_SCENARIO_LIST) {
        const opt = document.createElement('option');
        opt.value = meta.id;
        opt.textContent = meta.label;
        scenSelect.append(opt);
      }
      scenRow.append(field('Perception Test Scenario', scenSelect));
      addBtn(
        scenRow,
        'Load',
        () => {
          const val = scenSelect.value;
          if (!isPerceptionScenarioId(val)) return;
          const diff: PerceptionDifficultyId = isPerceptionDifficultyId(
            this.#difficultySelect.value,
          )
            ? this.#difficultySelect.value
            : 'standard';
          loadScenario(createPerceptionScenario(val, { difficulty: diff }));
        },
        'load-perception-scenario',
      );
      panel.append(scenRow);

      const convoyRow = document.createElement('div');
      convoyRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.26rem;';
      addBtn(
        convoyRow,
        'Convoy (3M + 2DD)',
        () => {
          const diff: PerceptionDifficultyId = isPerceptionDifficultyId(
            this.#difficultySelect.value,
          )
            ? this.#difficultySelect.value
            : 'standard';
          loadScenario(createConvoySandboxScenario({ difficulty: diff }));
        },
        'load-convoy-scenario',
      );
      addBtn(
        convoyRow,
        'Tribal (G03) + G (H31)',
        () => {
          loadScenario(
            createDestroyerSandboxScenario({ compareBothClasses: true, perceptionEnabled: false }),
          );
        },
        'load-compare-destroyers',
      );
      panel.append(convoyRow);
    }

    // --- Synthetic Event Injection (non-omniscient gameplay interface) ---
    const synthHeader = document.createElement('div');
    synthHeader.style.cssText =
      'font-size:0.67rem;letter-spacing:0.06em;text-transform:uppercase;opacity:0.8;margin-top:0.1rem;';
    synthHeader.textContent = 'Synthetic Intel Injection';
    panel.append(synthHeader);

    const synthParamRow = document.createElement('div');
    synthParamRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.35rem;';
    this.#eventBearingInput = makeNumberInput(0, 359, 15, 270);
    this.#eventRangeInput = makeNumberInput(80, 2000, 50, 320);
    synthParamRow.append(field('Intel Bearing (°)', this.#eventBearingInput));
    synthParamRow.append(field('Est. Range (m)', this.#eventRangeInput));
    panel.append(synthParamRow);

    const inject = (partial: Omit<VesselIntelEvent, 'bearingDeg' | 'estimatedRangeM'>): void => {
      const brg = Number(this.#eventBearingInput.value);
      const rng = Number(this.#eventRangeInput.value);
      const needsBearing = partial.kind !== 'contactLost' && partial.kind !== 'allClear';
      this.#host.issue({
        type: 'injectVesselEvent',
        shipId: this.#shipId,
        event: {
          ...partial,
          source: 'synthetic',
          ...(needsBearing && Number.isFinite(brg) ? { bearingDeg: normalizeHeadingDeg(brg) } : {}),
          ...(needsBearing && Number.isFinite(rng) && rng > 0 ? { estimatedRangeM: rng } : {}),
        },
      });
    };

    const synthGrid = document.createElement('div');
    synthGrid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.26rem;';
    addBtn(
      synthGrid,
      'Acoustic (Alert)',
      () => inject({ kind: 'acousticContact', confidence: 0.55 }),
      'inject-event-acoustic',
    );
    addBtn(
      synthGrid,
      'Visual (Encounter)',
      () => inject({ kind: 'visualSighting', confidence: 0.92 }),
      'inject-event-visual',
    );
    addBtn(
      synthGrid,
      'Torpedo Alert',
      () => inject({ kind: 'torpedoAlert', confidence: 0.88 }),
      'inject-event-torpedo',
    );
    addBtn(synthGrid, 'Contact Lost', () => inject({ kind: 'contactLost' }), 'inject-event-lost');
    addBtn(synthGrid, 'All Clear', () => inject({ kind: 'allClear' }), 'inject-event-clear');
    addBtn(
      synthGrid,
      'Hull Alert',
      () => inject({ kind: 'damageImpact', confidence: 0.72 }),
      'inject-event-damage',
    );
    panel.append(synthGrid);

    // --- Direct FSM State & Helm Debug Overrides ---
    const overrideHeader = document.createElement('div');
    overrideHeader.style.cssText =
      'font-size:0.67rem;letter-spacing:0.06em;text-transform:uppercase;opacity:0.8;margin-top:0.2rem;';
    overrideHeader.textContent = 'Direct Overrides';
    panel.append(overrideHeader);

    this.#stateSelect = makeSelect();
    for (const st of VESSEL_AI_STATES) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = st;
      this.#stateSelect.append(opt);
    }
    this.#bag.listen(this.#stateSelect, 'change', () => {
      if (this.#syncing) return;
      const val = this.#stateSelect.value;
      if (isVesselAiState(val)) {
        this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, aiState: val });
      }
      onFocusBack();
    });
    panel.append(field('Force AI State', this.#stateSelect));

    const navGrid = document.createElement('div');
    navGrid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.35rem;';

    this.#speedInput = makeNumberInput(0, 35.5, 1, 14);
    this.#bag.listen(this.#speedInput, 'change', () => {
      if (this.#syncing) return;
      const kn = Number(this.#speedInput.value);
      if (Number.isFinite(kn)) {
        this.#host.issue({
          type: 'debugSetVessel',
          shipId: this.#shipId,
          targetSpeedMps: knotsToMps(clamp(kn, 0, 35.5)),
        });
      }
      onFocusBack();
    });

    this.#headingInput = makeNumberInput(0, 359, 5, 0);
    this.#bag.listen(this.#headingInput, 'change', () => {
      if (this.#syncing) return;
      const deg = Number(this.#headingInput.value);
      if (Number.isFinite(deg)) {
        this.#host.issue({
          type: 'debugSetVessel',
          shipId: this.#shipId,
          aiState: 'IDLE',
          targetHeadingDeg: normalizeHeadingDeg(deg),
        });
      }
      onFocusBack();
    });
    navGrid.append(field('Ordered Speed (kn)', this.#speedInput));
    navGrid.append(field('Manual Heading (°)', this.#headingInput));
    panel.append(navGrid);

    this.#integrityInput = makeNumberInput(0, 100, 5, 100);
    this.#bag.listen(this.#integrityInput, 'change', () => {
      if (this.#syncing) return;
      const pct = Number(this.#integrityInput.value);
      if (Number.isFinite(pct)) {
        this.#host.issue({
          type: 'debugSetVessel',
          shipId: this.#shipId,
          integrity: clamp(pct / 100, 0, 1),
        });
      }
      onFocusBack();
    });
    panel.append(field('Hull Integrity (%)', this.#integrityInput));

    const dmgRow = document.createElement('div');
    dmgRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.26rem;';
    addBtn(dmgRow, 'Torpedo Hit', () =>
      this.#host.issue({
        type: 'debugDamageVessel',
        shipId: this.#shipId,
        localX: 5.05,
        localZ: 4,
      }),
    );
    addBtn(dmgRow, 'Disable (30%)', () =>
      this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 0.3 }),
    );
    addBtn(dmgRow, 'Sink (0%)', () =>
      this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 0 }),
    );
    addBtn(dmgRow, 'Repair (100%)', () =>
      this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 }),
    );
    panel.append(dmgRow);

    // --- 7-State Damage Presets & Maneuver Lab (reproduce any state in 1 click) ---
    const presetHeader = document.createElement('div');
    presetHeader.style.cssText =
      'font-size:0.66rem;letter-spacing:0.1em;color:var(--amber, #f0a34b);margin-top:0.25rem;';
    presetHeader.textContent = 'Damage State Presets & Maneuver Lab';
    panel.append(presetHeader);

    const stateGrid = document.createElement('div');
    stateGrid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.24rem;';
    addBtn(
      stateGrid,
      '1 · OPERATIONAL',
      () => this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 }),
      'preset-operational',
    );
    addBtn(
      stateGrid,
      '2 · DAMAGED',
      () => {
        this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 });
        this.#host.issue({
          type: 'debugStructureVessel',
          shipId: this.#shipId,
          action: 'flood',
          index: 5,
          amount: 0.3,
        });
      },
      'preset-damaged',
    );
    addBtn(
      stateGrid,
      '3 · HEAVILY DMG',
      () => {
        this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 });
        this.#host.issue({
          type: 'debugDamageVessel',
          shipId: this.#shipId,
          localX: 4.8,
          localZ: 36,
          depthM: 2.0,
          powerFraction: 1.0,
        });
      },
      'preset-heavily-damaged',
    );
    addBtn(
      stateGrid,
      '4 · CRITICAL',
      () => {
        this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 });
        this.#host.issue({
          type: 'debugDamageVessel',
          shipId: this.#shipId,
          localX: 4.9,
          localZ: 24,
          depthM: 1.8,
          powerFraction: 1.15,
        });
        this.#host.issue({
          type: 'debugStructureVessel',
          shipId: this.#shipId,
          action: 'fire',
          index: 4,
          amount: 0.85,
        });
      },
      'preset-critical',
    );
    addBtn(
      stateGrid,
      '5 · DISABLED',
      () => {
        this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 });
        this.#host.issue({
          type: 'debugDamageVessel',
          shipId: this.#shipId,
          localX: 5.05,
          localZ: -6,
          depthM: 2.6,
          powerFraction: 1.0,
        });
      },
      'preset-disabled',
    );
    addBtn(
      stateGrid,
      '6 · SINKING (Break)',
      () => {
        this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 });
        this.#host.issue({
          type: 'debugDamageVessel',
          shipId: this.#shipId,
          localX: 0.4,
          localZ: 0,
          depthM: 4.5,
          powerFraction: 1.35,
        });
      },
      'preset-sinking',
    );
    addBtn(
      stateGrid,
      'Turn +90°',
      () => {
        const cur = this.#lastShips.find((s) => s.id === this.#shipId);
        const nextHdg = normalizeHeadingDeg((cur?.headingDeg ?? 0) + 90);
        this.#host.issue({
          type: 'debugSetVessel',
          shipId: this.#shipId,
          aiState: 'IDLE',
          targetHeadingDeg: nextHdg,
          targetSpeedMps: Math.max(cur?.speedMps ?? 0, knotsToMps(18)),
        });
      },
      'maneuver-turn-90',
    );
    addBtn(
      stateGrid,
      'Full Ahead / Stop',
      () => {
        const cur = this.#lastShips.find((s) => s.id === this.#shipId);
        const fast = (cur?.targetSpeedMps ?? cur?.speedMps ?? 0) > 2;
        this.#host.issue({
          type: 'debugSetVessel',
          shipId: this.#shipId,
          aiState: 'IDLE',
          targetSpeedMps: fast ? 0 : knotsToMps(34),
        });
      },
      'maneuver-speed-toggle',
    );
    panel.append(stateGrid);

    // --- Sectional structure (dev): targeted hits, flooding, fire, girder collapse ---
    const structHeader = document.createElement('div');
    structHeader.style.cssText =
      'font-size:0.66rem;letter-spacing:0.1em;color:var(--amber, #f0a34b);margin-top:0.3rem;';
    structHeader.textContent = 'Hull Sections & Structural Damage';
    panel.append(structHeader);
    this.#sectionSelect = makeSelect();
    this.#sectionSelect.dataset['testid'] = 'structure-section';
    this.#intensityInput = makeNumberInput(0.25, 2, 0.25, 1);
    this.#intensityInput.dataset['testid'] = 'structure-intensity';
    const structParams = document.createElement('div');
    structParams.style.cssText = 'display:grid;grid-template-columns:1.4fr 1fr;gap:0.26rem;';
    structParams.append(field('Section', this.#sectionSelect));
    structParams.append(field('Intensity (x)', this.#intensityInput));
    panel.append(structParams);
    const sectionIndex = (): number => Math.max(0, Number(this.#sectionSelect.value) || 0);
    const intensity = (): number => clamp(Number(this.#intensityInput.value) || 1, 0.25, 2);
    const sectionMidZ = (): number => {
      const ship = this.#lastShips.find((sh) => sh.id === this.#shipId);
      const layout = ship ? getVesselClassConfig(ship.shipClass).structure : undefined;
      const sec = layout?.sections[sectionIndex()];
      return sec ? (sec.zMinM + sec.zMaxM) / 2 : 0;
    };
    const structRow = document.createElement('div');
    structRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.26rem;';
    addBtn(
      structRow,
      'Torpedo @ Section',
      () =>
        this.#host.issue({
          type: 'debugDamageVessel',
          shipId: this.#shipId,
          localX: 5.05,
          localZ: sectionMidZ(),
          depthM: 3.2,
          powerFraction: intensity(),
        }),
      'structure-torpedo',
    );
    addBtn(
      structRow,
      'Under-Keel @ Section',
      () =>
        this.#host.issue({
          type: 'debugDamageVessel',
          shipId: this.#shipId,
          localX: 0.4,
          localZ: sectionMidZ(),
          depthM: 4.4,
          powerFraction: intensity(),
        }),
      'structure-keel',
    );
    addBtn(
      structRow,
      'Flood Section',
      () =>
        this.#host.issue({
          type: 'debugStructureVessel',
          shipId: this.#shipId,
          action: 'flood',
          index: sectionIndex(),
          amount: clamp(0.3 * intensity(), 0, 1),
        }),
      'structure-flood',
    );
    addBtn(
      structRow,
      'Ignite Section',
      () =>
        this.#host.issue({
          type: 'debugStructureVessel',
          shipId: this.#shipId,
          action: 'fire',
          index: sectionIndex(),
          amount: clamp(0.45 * intensity(), 0, 1),
        }),
      'structure-fire',
    );
    addBtn(
      structRow,
      'Collapse Joint (fwd)',
      () =>
        this.#host.issue({
          type: 'debugStructureVessel',
          shipId: this.#shipId,
          action: 'collapse',
          index: sectionIndex(),
        }),
      'structure-collapse',
    );
    addBtn(
      structRow,
      'Reset Destroyer',
      () => this.#host.issue({ type: 'debugSetVessel', shipId: this.#shipId, integrity: 1 }),
      'structure-reset',
    );
    panel.append(structRow);
    if (host.inspectSection) {
      const inspect = host.inspectSection;
      const views = document.createElement('div');
      views.style.cssText = structRow.style.cssText;
      addBtn(
        views,
        'Surface View',
        () => inspect(this.#shipId, sectionMidZ(), false),
        'structure-view-surface',
      );
      addBtn(
        views,
        'Underwater View',
        () => inspect(this.#shipId, sectionMidZ(), true),
        'structure-view-underwater',
      );
      panel.append(views);
    }
    if (host.setFunnelMarkersVisible) {
      const setMarkers = host.setFunnelMarkersVisible;
      const markerRow = document.createElement('label');
      markerRow.style.cssText = 'display:flex;gap:0.3rem;align-items:center;font-size:0.66rem;';
      const markerCheck = document.createElement('input');
      markerCheck.type = 'checkbox';
      markerCheck.dataset['testid'] = 'structure-funnel-markers';
      this.#bag.listen(markerCheck, 'change', () => setMarkers(markerCheck.checked));
      markerRow.append(markerCheck, document.createTextNode('Show funnel smoke emitters'));
      panel.append(markerRow);
    }

    // --- Patrol Waypoints ---
    this.#presetSelect = makeSelect();
    for (const id of DESTROYER_ROUTE_PRESET_IDS) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = DESTROYER_ROUTE_PRESETS[id].label;
      this.#presetSelect.append(opt);
    }
    this.#bag.listen(this.#presetSelect, 'change', () => {
      if (!isDestroyerRoutePresetId(this.#presetSelect.value)) return;
      this.#activePreset = this.#presetSelect.value;
      const preset = DESTROYER_ROUTE_PRESETS[this.#activePreset];
      this.#loopCheck.checked = preset.loop;
      this.#waypointsArea.value = formatWaypoints(preset.waypoints);
      this.#host.issue({
        type: 'debugSetVessel',
        shipId: this.#shipId,
        waypoints: preset.waypoints,
        loop: preset.loop,
        aiState: preset.initialAiState,
        targetSpeedMps: preset.startSpeedMps,
      });
      onFocusBack();
    });
    panel.append(field('Patrol Preset', this.#presetSelect));

    const loopWrap = document.createElement('label');
    loopWrap.style.cssText = 'display:flex;align-items:center;gap:0.4rem;font-size:0.7rem;';
    this.#loopCheck = document.createElement('input');
    this.#loopCheck.type = 'checkbox';
    this.#loopCheck.checked = true;
    this.#bag.listen(this.#loopCheck, 'change', () => {
      this.#host.issue({
        type: 'debugSetVessel',
        shipId: this.#shipId,
        loop: this.#loopCheck.checked,
      });
      onFocusBack();
    });
    loopWrap.append(this.#loopCheck, document.createTextNode('Loop waypoints'));
    panel.append(loopWrap);

    this.#waypointsArea = document.createElement('textarea');
    this.#waypointsArea.rows = 4;
    this.#waypointsArea.spellcheck = false;
    this.#waypointsArea.style.cssText =
      'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.25rem;font:500 0.68rem/1.3 ui-monospace,Consolas,monospace;resize:vertical;';
    this.#waypointsArea.value = formatWaypoints(
      initialShip?.ai?.patrol?.waypoints ?? DESTROYER_ROUTE_PRESETS.patrolBox.waypoints,
    );
    panel.append(field('Waypoints (x, z per line)', this.#waypointsArea));

    const routeRow = document.createElement('div');
    routeRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.26rem;';
    addBtn(routeRow, 'Apply Waypoints', () => {
      const wps = parseWaypoints(this.#waypointsArea.value);
      this.#host.issue({
        type: 'debugSetVessel',
        shipId: this.#shipId,
        waypoints: wps,
        loop: this.#loopCheck.checked,
        aiState: wps.length > 0 ? 'PATROL' : 'IDLE',
      });
    });
    addBtn(routeRow, 'Free Roam (C)', () => this.#host.toggleFreeRoam());
    panel.append(routeRow);

    const lifeRow = document.createElement('div');
    lifeRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.26rem;';
    addBtn(lifeRow, 'Respawn Destroyer', () => {
      const wps = parseWaypoints(this.#waypointsArea.value);
      const fresh = createSandboxDestroyer({
        preset: this.#activePreset,
        ...(wps.length > 0 ? { waypoints: wps } : {}),
        loop: this.#loopCheck.checked,
      });
      this.#host.issue({ type: 'debugRespawnVessel', ship: fresh });
    });
    addBtn(lifeRow, 'Reset Scenario', () => this.#host.resetScenario());
    panel.append(lifeRow);

    container.append(panel);
    this.element = panel;
    this.#bag.add(() => panel.remove());

    if (initialShip) this.#syncControls(initialShip);
  }

  /** Refreshes live FSM inspection & transition history overlay at ~10 Hz (writes DOM only on change). */
  update(snapshot: SimulationSnapshot, frameDtS: number): void {
    this.#elapsedS += Math.max(0, frameDtS);
    if (this.#elapsedS < OVERLAY_REFRESH_S) return;
    this.#elapsedS = 0;

    this.#syncVesselList(snapshot.ships);
    this.#lastShips = snapshot.ships;
    const ship = snapshot.ships.find((s) => s.id === this.#shipId) ?? snapshot.ships[0];
    if (ship) this.#syncSections(ship);
    const groupLines = formatGroupLines(snapshot);
    if (!ship) {
      const emptyText =
        groupLines.length > 0
          ? ['DEV ENTITY OVERLAY', ...groupLines, 'No active vessels remaining'].join('\n')
          : 'DEV ENTITY OVERLAY\nNo enemy vessel active';
      if (emptyText !== this.#lastTelemetryKey) {
        this.#lastTelemetryKey = emptyText;
        setText(this.overlayElement, emptyText);
      }
      return;
    }
    this.#shipId = ship.id;

    const activeEl = document.activeElement;
    if (!this.element.contains(activeEl)) {
      this.#syncControls(ship);
    }

    const sub = snapshot.submarine;
    const dx = ship.positionM.x - sub.positionM.x;
    const dz = ship.positionM.z - sub.positionM.z;
    const rangeM = Math.hypot(dx, dz);
    const bearingDeg = normalizeHeadingDeg(Math.atan2(dx, dz) * RAD_TO_DEG);
    const ai = ship.ai;
    const aiState: VesselAiState = ai?.state ?? 'IDLE';
    const aiTimeS = ai?.stateTimeS ?? 0;
    const speedKn = mpsToKnots(ship.speedMps);
    const ordSpeedKn = mpsToKnots(ship.targetSpeedMps ?? ai?.targetSpeedMps ?? ship.speedMps);
    const ordHdg = ship.targetHeadingDeg ?? ai?.targetHeadingDeg ?? ship.headingDeg;
    const integrityPct = Math.round((ship.integrity ?? 1) * 100);
    const phase = this.#host.getShipPhase(ship.id) ?? '—';

    // Non-omniscient knowledge & FSM cooldowns inspection.
    const kn = ai?.knowledge;
    const cd = ai?.cooldowns;
    const confPct = Math.round((kn?.confidence ?? 0) * 100);
    const datumText = kn?.datumPositionM
      ? `(${Math.round(kn.datumPositionM.x)}, ${Math.round(kn.datumPositionM.z)}) m`
      : 'none';
    const intelAge =
      kn?.lastIntelTimeS !== null && kn?.lastIntelTimeS !== undefined
        ? `${Math.max(0, snapshot.timeS - kn.lastIntelTimeS).toFixed(1)}s ago`
        : '—';
    const cooldownLine = cd
      ? `Cooldowns reAlert ${cd.reAlertS.toFixed(1)}s · reEnc ${cd.reEncounterS.toFixed(1)}s · deesc ${cd.deescalationS.toFixed(1)}s`
      : 'Cooldowns —';

    const patrol = ai?.patrol;
    let routeLine = 'Patrol    none';
    if (aiState === 'SEARCHING' && ai?.search) {
      routeLine = `Search    leg ${ai.search.legIndex + 1}/${ai.search.waypoints.length} @ (${Math.round(ai.search.centerM.x)}, ${Math.round(ai.search.centerM.z)})`;
    } else if (patrol && patrol.waypoints.length > 0) {
      const wp = patrol.waypoints[patrol.currentIndex];
      const wpDist = wp ? Math.hypot(wp.x - ship.positionM.x, wp.z - ship.positionM.z) : 0;
      routeLine = `Patrol    WP ${patrol.currentIndex + 1}/${patrol.waypoints.length} (${Math.round(wpDist)} m)${patrol.loop ? ' [loop]' : ''}`;
    }

    const history = ai?.transitionHistory ?? [];
    const recent = history.slice(-MAX_VISIBLE_HISTORY);
    const historyLines =
      recent.length > 0
        ? recent.map((tr) => {
            const trig = tr.triggerKind ? `/${tr.triggerKind}` : '';
            return `  ${tr.timeS.toFixed(1).padStart(5)}s  ${tr.from} -> ${tr.to} (${tr.reason}${trig})`;
          })
        : ['  (no transitions yet)'];

    // Abstract perception & uncertainty telemetry.
    const perc = ship.perception;
    const percCfg = snapshot.perception;
    const percLines: string[] = [];
    if (percCfg?.enabled && perc) {
      const awPct = Math.round(perc.awareness * 100);
      const certPct = Math.round(perc.certainty * 100);
      const estPos = perc.estimatedDatumM
        ? `(${Math.round(perc.estimatedDatumM.x)}, ${Math.round(perc.estimatedDatumM.z)}) m ±${Math.round(perc.uncertaintyRadiusM)} m`
        : 'none';
      percLines.push(
        `Awareness ${perc.level} (${awPct}%) · ch ${perc.activeChannel} · cert ${certPct}%`,
        `Sensors   vis ${perc.visualSignal.toFixed(2)} (${Math.round(perc.effectiveVisualRangeM)}m) · ac ${perc.acousticSignal.toFixed(2)} (${Math.round(perc.effectiveAcousticRangeM)}m) · sonar ${perc.sonarSignal.toFixed(2)} · ${percCfg.difficulty}`,
        `Estimate  ${estPos}${perc.holdRemainingS > 0 ? ` · hold ${perc.holdRemainingS.toFixed(1)}s` : ''}`,
      );
    } else {
      percLines.push(`Awareness sensors off (synthetic mode)`);
    }

    const targ = ship.targeting;
    const targetLine = targ?.selectedTarget
      ? `Target    ${targ.selectedTarget.entityId} [${targ.selectedTarget.positionKind}] ${Math.round(targ.selectedTarget.confidence * 100)}% · wpn ${targ.recommendedWeapon} · gun:${targ.gunBlockReason}`
      : `Target    none (${targ?.invalidReason ?? 'noContacts'}) · contacts ${ship.contacts?.length ?? 0}`;

    const text = [
      ...groupLines,
      `DEV · ${ship.name} [${ship.shipClass}]${ship.groupId ? ` · grp ${ship.groupId}` : ''}`,
      `Faction   ${ship.faction ?? 'unknown'} (${ship.affiliation ?? 'neutral'})`,
      ...percLines,
      targetLine,
      `FSM State ${aiState} (dwell ${aiTimeS.toFixed(1)} s)`,
      cooldownLine,
      `Intel     conf ${confPct}% · ${kn?.lastIntelKind ?? 'none'} (${intelAge})`,
      `Datum     ${datumText}${kn?.lastKnownBearingDeg !== null && kn?.lastKnownBearingDeg !== undefined ? ` · brg ${Math.round(kn.lastKnownBearingDeg)}°` : ''}`,
      `Speed     ${speedKn.toFixed(1)} kn (ord ${ordSpeedKn.toFixed(1)} kn)`,
      `Heading   ${ship.headingDeg.toFixed(1)}° (ord ${ordHdg.toFixed(1)}°) · yaw ${(ship.yawRateDegPerS ?? 0).toFixed(2)}°/s · rud ${((ship.rudderAngle ?? 0) * 32).toFixed(0)}°`,
      `Integrity ${integrityPct}% · hits ${ship.hitCount}/${ship.maxHits} · ${vesselDamageStateOf(ship)} (${phase})`,
      `Pos / Sub (${Math.round(ship.positionM.x)}, ${Math.round(ship.positionM.z)}) m · ${Math.round(rangeM)} m @ ${bearingDeg.toFixed(0)}°`,
      routeLine,
      ...formatStructureLines(ship),
      `Transitions (${history.length} total):`,
      ...historyLines,
    ].join('\n');

    if (text !== this.#lastTelemetryKey) {
      this.#lastTelemetryKey = text;
      setText(this.overlayElement, text);
    }
  }

  dispose(): void {
    this.#bag.dispose();
  }

  /** Fills the section selector from the selected ship's class layout (on class change only). */
  #syncSections(ship: NavalShipState): void {
    const layout = getVesselClassConfig(ship.shipClass).structure;
    const key = layout ? ship.shipClass : '';
    if (key === this.#sectionKey) return;
    this.#sectionKey = key;
    const keep = this.#sectionSelect.value;
    this.#sectionSelect.replaceChildren();
    layout?.sections.forEach((sec, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `${i} · ${sec.id} (${sec.zMinM.toFixed(0)}..${sec.zMaxM.toFixed(0)} m)`;
      this.#sectionSelect.append(opt);
    });
    this.#sectionSelect.disabled = !layout;
    if (keep && layout && Number(keep) < layout.sections.length) this.#sectionSelect.value = keep;
  }

  #syncVesselList(ships: readonly NavalShipState[]): void {
    const key = ships.map((s) => `${s.id}:${s.damageState}`).join('|');
    if (key === this.#vesselListKey) return;
    this.#vesselListKey = key;
    this.#syncing = true;
    this.#vesselSelect.replaceChildren();
    for (const s of ships) {
      const opt = document.createElement('option');
      opt.value = s.id;
      const roleTag = s.role === 'merchant' ? 'M' : 'DD';
      const stateTag = s.damageState === 'intact' ? '' : ` [${s.damageState}]`;
      opt.textContent = `[${roleTag}] ${s.name}${stateTag}`;
      if (s.id === this.#shipId) opt.selected = true;
      this.#vesselSelect.append(opt);
    }
    if (ships.length > 0 && !ships.some((s) => s.id === this.#shipId)) {
      this.#shipId = ships[0]!.id;
      this.#vesselSelect.value = this.#shipId;
    }
    this.#syncing = false;
  }

  #syncControls(ship: NavalShipState): void {
    this.#syncing = true;
    const st = ship.ai?.state ?? 'IDLE';
    if (this.#stateSelect.value !== st) this.#stateSelect.value = st;
    const ordKn =
      Math.round(mpsToKnots(ship.targetSpeedMps ?? ship.ai?.targetSpeedMps ?? ship.speedMps) * 10) /
      10;
    this.#speedInput.value = String(ordKn);
    this.#headingInput.value = String(
      Math.round(ship.targetHeadingDeg ?? ship.ai?.targetHeadingDeg ?? ship.headingDeg),
    );
    this.#integrityInput.value = String(Math.round((ship.integrity ?? 1) * 100));
    this.#syncing = false;
  }
}

function formatGroupLines(snapshot: SimulationSnapshot): string[] {
  const groups = snapshot.groups;
  if (!groups || groups.length === 0) return [];
  const lines: string[] = [];
  for (const g of groups) {
    const merchants = g.members.filter((m) => m.role === 'merchant').length;
    const escorts = g.members.filter((m) => m.role === 'escort').length;
    const spdKn = mpsToKnots(g.speedMps).toFixed(1);
    const wpCount = g.route.waypoints.length;
    const wpPart = wpCount > 0 ? ` · WP ${g.route.currentIndex + 1}/${wpCount}` : '';
    const alertPart = g.alertRemainingS > 0 ? ` · alert ${g.alertRemainingS.toFixed(0)}s` : '';
    const wrecks = snapshot.wrecks?.length ?? 0;
    lines.push(
      `GROUP · ${g.name} [${g.status.toUpperCase()}] (${merchants}M + ${escorts}DD · wrecks ${wrecks})`,
      `Course    ${spdKn} kn @ ${g.headingDeg.toFixed(0)}°${wpPart}${alertPart}`,
    );
    const recent = g.events.slice(-3);
    if (recent.length > 0) {
      for (const ev of recent) {
        const who = ev.shipId ? ` ${ev.shipId}` : '';
        lines.push(`  [${ev.timeS.toFixed(1).padStart(5)}s] ${ev.kind}${who}`);
      }
    }
  }
  lines.push('────────────────────────────────────────');
  return lines;
}

function makeSelect(): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.style.cssText =
    'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;';
  return sel;
}

function makeNumberInput(min: number, max: number, step: number, value: number): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.style.cssText =
    'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;';
  return input;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('label');
  wrap.style.cssText = 'display:grid;gap:0.16rem;font-size:0.69rem;';
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, control);
  return wrap;
}

function formatWaypoints(waypoints: readonly VesselWaypoint[]): string {
  return waypoints.map((wp) => `${Math.round(wp.x)}, ${Math.round(wp.z)}`).join('\n');
}

function parseWaypoints(text: string): VesselWaypoint[] {
  const out: VesselWaypoint[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/[,\s]+/).map(Number);
    const x = parts[0];
    const z = parts[1];
    if (x !== undefined && z !== undefined && Number.isFinite(x) && Number.isFinite(z)) {
      out.push({ x, z });
    }
  }
  return out;
}

const pct = (v: number): string => `${Math.round(v * 100)}`.padStart(3);

/** Per-section structural readout for the dev overlay (empty for classes without sections). */
export function formatStructureLines(ship: NavalShipState): string[] {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  const st = ship.structure;
  if (!layout || !st) return [];
  const m = deriveStructuralMetrics(layout, st);
  const lines = [
    `Structure buoy ${pct(m.buoyancyMargin)}% · hull ${pct(m.hullIntegrity)}% · trim ${m.trimDeg.toFixed(1)}° · list ${m.listDeg.toFixed(1)}° · bias ${(m.helmBias * 100).toFixed(0)}% · ${m.operationalState} · loss ${m.lossCause}`,
    `Systems   prop ${pct(m.propulsion)}% · steer ${pct(m.steering)}% · guns ${pct(m.gunnery)}% · asw ${pct(m.asw)}% · cmd ${pct(m.command)}%${m.immobilized ? ' · IMMOBILIZED' : ''}${m.withdrawing ? ' · WITHDRAWING' : ''}`,
  ];
  const motion = ship.hullMotion;
  if (motion) {
    const body = (pose: typeof motion.aft): string =>
      `${pose.sinkM.toFixed(1)} m · ${pose.resting ? 'on seabed' : `trim ${(pose.pitchRad * RAD_TO_DEG).toFixed(1)}°`}`;
    lines.push(
      motion.fore
        ? `Bodies    aft ${body(motion.aft)} | fore ${body(motion.fore)}`
        : `Body      ${body(motion.aft)}`,
    );
  }
  for (let i = layout.sections.length - 1; i >= 0; i--) {
    const lay = layout.sections[i]!;
    const sec = st.sections[i];
    if (!sec) continue;
    const lost = lay.components
      .map((c, k) => {
        const status = componentStatus(sec.components[k] ?? 1);
        return status === 'ok' ? '' : `${c.id}:${status === 'destroyed' ? 'X' : '~'}`;
      })
      .filter((x) => x !== '')
      .join(' ');
    lines.push(
      `  ${lay.id.padEnd(11)} int ${pct(sec.integrity)} flood ${pct(sec.flooding)}${sec.floodRate > 0.0005 ? '↑' : ''} buoy ${pct(sectionBuoyancyMargin(layout, sec)).trim()}% fire ${pct(sec.fire)} brch ${sec.breaches}${lost ? ` · ${lost}` : ''}`,
    );
    if (i > 0) {
      const j = i - 1;
      const broken = st.brokenJoint === j;
      lines.push(
        `  ── joint ${j} @ ${jointZ(layout, j).toFixed(1)} m · girder ${broken ? 'BROKEN' : `${pct(st.joints[j] ?? 1)}%`}`,
      );
    }
  }
  lines.push(
    `Outcomes  ${st.outcomes.length > 0 ? st.outcomes.join(', ') : 'none'} · hits ${st.hits}`,
  );
  return lines;
}
