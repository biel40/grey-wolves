import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  isWeatherConditionId,
  WEATHER_CONDITION_IDS,
  type WeatherConditionId,
} from '../simulation/navalAiConfig.ts';
import type { Command, NavalShipState, SimulationSnapshot } from '../simulation/types.ts';
import {
  isPerceptionDifficultyId,
  PERCEPTION_DIFFICULTY_IDS,
  PERCEPTION_DIFFICULTY_PRESETS,
} from '../simulation/vesselPerception.ts';
import { setText } from './dom.ts';
import { formatNavalAiDebugLines, type NavalAiDebugPerfStats } from './navalAiDebug.ts';

const REFRESH_S = 0.1;

export interface NavalAiDebugHost {
  readonly issue: (command: Command) => void;
  readonly toggleFreeRoam: () => void;
  readonly setVizVisible?: (visible: boolean) => void;
  readonly isVizVisible?: () => boolean;
  readonly getPerfStats?: () => NavalAiDebugPerfStats;
}

/**
 * Development-only Naval AI Debug Mode panel (`?aidebug`, disabled by default).
 * Dynamically imported inside `import.meta.env.DEV` so production bundles stay clean.
 * Displays live FSM state, contact registry, targeting validity reasons, weapon firing
 * block reasons, state transitions, and quick stimulus / weather test controls.
 */
export class NavalAiDebugPanel implements Disposable {
  readonly element: HTMLElement;
  readonly readoutElement: HTMLPreElement;
  readonly #bag = new DisposableBag();
  readonly #host: NavalAiDebugHost;
  readonly #shipSelect: HTMLSelectElement;
  readonly #weatherSelect: HTMLSelectElement;
  readonly #difficultySelect: HTMLSelectElement;
  #shipId = '';
  #shipListKey = '';
  #elapsedS = REFRESH_S;
  #lastText = '';

  constructor(container: HTMLElement, host: NavalAiDebugHost, onFocusBack: () => void) {
    this.#host = host;

    const panel = document.createElement('aside');
    panel.className = 'hud-plate';
    panel.dataset['testid'] = 'naval-ai-debug-panel';
    panel.dataset['interactive'] = '';
    panel.style.cssText =
      'position:fixed;top:4.5rem;left:0.75rem;z-index:46;width:30rem;max-width:calc(100vw - 1.5rem);max-height:calc(100vh - 9.5rem);overflow-y:auto;padding:0.55rem 0.7rem;display:grid;gap:0.4rem;font:500 0.69rem/1.34 ui-monospace,Consolas,monospace;color:#d8e2dc;pointer-events:auto;';

    const header = document.createElement('div');
    header.className = 'engraved';
    header.textContent = 'DEV · Naval AI & Target Acquisition Debug';
    panel.append(header);

    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:0.3rem;align-items:center;';

    this.#shipSelect = makeSelect();
    this.#shipSelect.dataset['testid'] = 'ai-debug-ship-select';
    this.#bag.listen(this.#shipSelect, 'change', () => {
      this.#shipId = this.#shipSelect.value;
      this.#lastText = '';
      onFocusBack();
    });

    this.#difficultySelect = makeSelect();
    this.#difficultySelect.dataset['testid'] = 'ai-debug-difficulty-select';
    for (const id of PERCEPTION_DIFFICULTY_IDS) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = `Diff: ${PERCEPTION_DIFFICULTY_PRESETS[id].label}`;
      if (id === 'standard') opt.selected = true;
      this.#difficultySelect.append(opt);
    }
    this.#bag.listen(this.#difficultySelect, 'change', () => {
      const val = this.#difficultySelect.value;
      if (isPerceptionDifficultyId(val)) {
        this.#host.issue({ type: 'setPerceptionConfig', difficulty: val });
      }
      onFocusBack();
    });

    this.#weatherSelect = makeSelect();
    this.#weatherSelect.dataset['testid'] = 'ai-debug-weather-select';
    for (const w of WEATHER_CONDITION_IDS) {
      const opt = document.createElement('option');
      opt.value = w;
      opt.textContent = `Weather: ${w}`;
      if (w === 'overcast') opt.selected = true;
      this.#weatherSelect.append(opt);
    }
    this.#bag.listen(this.#weatherSelect, 'change', () => {
      const val = this.#weatherSelect.value;
      if (isWeatherConditionId(val)) {
        this.#host.issue({ type: 'setPerceptionConfig', weather: val as WeatherConditionId });
      }
      onFocusBack();
    });

    bar.append(this.#shipSelect, this.#difficultySelect, this.#weatherSelect);

    const addButton = (label: string, testId: string, onClick: () => void): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mech';
      btn.style.fontSize = '0.63rem';
      btn.textContent = label;
      btn.dataset['testid'] = testId;
      this.#bag.listen(btn, 'click', () => {
        onClick();
        onFocusBack();
      });
      bar.append(btn);
    };

    addButton('Spawn Smoke', 'ai-debug-spawn-smoke', () => {
      this.#host.issue({
        type: 'debugSpawnSmoke',
        positionM: { x: 900, z: 950 },
        sourceKind: 'explosion',
        intensity: 0.95,
        durationS: 60,
      });
    });

    if (host.setVizVisible) {
      addButton('Toggle 3D Viz', 'ai-debug-toggle-viz', () => {
        host.setVizVisible?.(!(host.isVizVisible?.() ?? true));
      });
    }

    addButton('Reset Stats', 'ai-debug-reset-stats', () => {
      if (this.#shipId) {
        this.#host.issue({ type: 'debugArtillery', shipId: this.#shipId, action: 'resetStats' });
      }
    });

    addButton('Free Roam (C)', 'ai-debug-free-roam', () => host.toggleFreeRoam());

    panel.append(bar);

    const combatBar = document.createElement('div');
    combatBar.style.cssText = 'display:flex;flex-wrap:wrap;gap:0.25rem;align-items:center;';
    const addCombatBtn = (label: string, testId: string, cmd: Command): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mech';
      btn.style.fontSize = '0.6rem';
      btn.textContent = label;
      btn.dataset['testid'] = testId;
      this.#bag.listen(btn, 'click', () => {
        this.#host.issue(cmd);
        onFocusBack();
      });
      combatBar.append(btn);
    };

    addCombatBtn('Hit: Bow', 'combat-hit-bow', {
      type: 'debugSubmarineDamage',
      action: 'shellHit',
      zone: 'bow',
    });
    addCombatBtn('Hit: Waterline', 'combat-hit-waterline', {
      type: 'debugSubmarineDamage',
      action: 'shellHit',
      zone: 'waterline',
    });
    addCombatBtn('Hit: Stern', 'combat-hit-stern', {
      type: 'debugSubmarineDamage',
      action: 'shellHit',
      zone: 'stern',
    });
    addCombatBtn('Hit: Tower', 'combat-hit-tower', {
      type: 'debugSubmarineDamage',
      action: 'shellHit',
      zone: 'conningTower',
    });
    addCombatBtn('Hit: External', 'combat-hit-external', {
      type: 'debugSubmarineDamage',
      action: 'shellHit',
      zone: 'midships',
      surfaceKind: 'external',
    });
    addCombatBtn('Near Miss', 'combat-near-miss', {
      type: 'debugSubmarineDamage',
      action: 'nearMiss',
    });
    addCombatBtn('DC Stick', 'combat-dc-stick', {
      type: 'debugDepthCharge',
      action: 'dropStick',
    });
    addCombatBtn('DC 20m', 'combat-dc-shallow', {
      type: 'debugDepthCharge',
      action: 'detonateNear',
      triggerDepthM: 20,
      offsetM: 18,
      intensity: 1.0,
    });
    addCombatBtn('DC 45m', 'combat-dc-medium', {
      type: 'debugDepthCharge',
      action: 'detonateNear',
      triggerDepthM: 45,
      offsetM: 22,
      intensity: 1.0,
    });
    addCombatBtn('DC 85m', 'combat-dc-deep', {
      type: 'debugDepthCharge',
      action: 'detonateNear',
      triggerDepthM: 85,
      offsetM: 22,
      intensity: 1.0,
    });
    addCombatBtn('DC Low FX', 'combat-dc-low', {
      type: 'debugDepthCharge',
      action: 'detonateNear',
      triggerDepthM: 22,
      offsetM: 26,
      intensity: 0.55,
    });
    addCombatBtn('DC High FX', 'combat-dc-high', {
      type: 'debugDepthCharge',
      action: 'detonateNear',
      triggerDepthM: 22,
      offsetM: 14,
      intensity: 1.55,
    });
    addCombatBtn('ASDIC Ping', 'combat-asdic-ping', {
      type: 'debugAsdicPing',
    });
    addCombatBtn('Force Lost', 'combat-force-lost', {
      type: 'debugForceContactLost',
    });
    addCombatBtn('Kill Diesel', 'combat-kill-diesel', {
      type: 'debugSubmarineDamage',
      action: 'subsystem',
      subsystem: 'dieselEngines',
    });
    addCombatBtn('Kill Elec', 'combat-kill-elec', {
      type: 'debugSubmarineDamage',
      action: 'subsystem',
      subsystem: 'electricMotors',
    });
    addCombatBtn('Flood +25%', 'combat-flood', {
      type: 'debugSubmarineDamage',
      action: 'flooding',
      delta: 0.25,
    });
    addCombatBtn('Sub Critical', 'combat-sub-critical', {
      type: 'debugSubmarineDamage',
      action: 'critical',
    });
    addCombatBtn('Spawn Escort', 'combat-spawn-escort', {
      type: 'debugSpawnEscort',
    });
    addCombatBtn('Destroy Sub', 'combat-destroy-sub', {
      type: 'debugSubmarineDamage',
      action: 'destroy',
    });
    addCombatBtn('Repair All', 'combat-repair-all', {
      type: 'debugSubmarineDamage',
      action: 'repairAll',
    });
    panel.append(combatBar);

    const readout = document.createElement('pre');
    readout.dataset['testid'] = 'naval-ai-debug-readout';
    readout.style.cssText = 'margin:0;white-space:pre-wrap;word-break:break-word;';
    panel.append(readout);

    container.append(panel);
    this.element = panel;
    this.readoutElement = readout;
    this.#bag.add(() => panel.remove());
  }

  update(snapshot: SimulationSnapshot, frameDtS: number): void {
    this.#elapsedS += Math.max(0, frameDtS);
    if (this.#elapsedS < REFRESH_S) return;
    this.#elapsedS = 0;

    this.#syncShips(snapshot.ships);
    const text = formatNavalAiDebugLines(
      snapshot,
      this.#shipId || undefined,
      this.#host.getPerfStats?.(),
    ).join('\n');
    if (text !== this.#lastText) {
      this.#lastText = text;
      setText(this.readoutElement, text);
    }
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #syncShips(ships: readonly NavalShipState[]): void {
    const key = ships.map((s) => `${s.id}:${s.damageState}`).join('|');
    if (key === this.#shipListKey) return;
    this.#shipListKey = key;
    this.#shipSelect.replaceChildren();
    for (const s of ships) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.name} (${s.role ?? s.shipClass})`;
      if (s.id === this.#shipId) opt.selected = true;
      this.#shipSelect.append(opt);
    }
    if (!this.#shipId || !ships.some((s) => s.id === this.#shipId)) {
      const preferred = ships.find((s) => s.role !== 'merchant') ?? ships[0];
      this.#shipId = preferred?.id ?? '';
      if (this.#shipId) this.#shipSelect.value = this.#shipId;
    }
  }
}

function makeSelect(): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.style.cssText =
    'background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.16rem 0.28rem;font:500 0.65rem ui-monospace,Consolas,monospace;';
  return sel;
}
