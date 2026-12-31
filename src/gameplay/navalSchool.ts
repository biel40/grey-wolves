import type { InputAction } from '../core/input/actions.ts';
import { t, type MessageKey } from '../i18n/index.ts';
import { DEFAULT_SUBMARINE_CONFIG as config, NAVAL_SCHOOL_CONFIG } from '../simulation/config.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import { TRAINING_SCENARIO, type Scenario } from './trainingScenario.ts';
import { createSandboxEncounterDestroyer, SANDBOX_ENCOUNTER_CONFIG } from './sandboxEncounter.ts';

export const phases = [
  'school.watch',
  'school.navigation',
  'school.diving',
  'school.weapons',
  'school.survival',
] as const;
export function schoolScenario(phase: number): Scenario {
  return {
    id: 'naval-school',
    title: t('school.title'),
    summary: t(phases[phase]!),
    initialLighting: 'day',
    initialSubmarine: TRAINING_SCENARIO.initialSubmarine,
    initialShips:
      phase === 3
        ? [{ ...TRAINING_SCENARIO.initialShips[0]!, name: t('school.target') }]
        : phase === 4
          ? [
              createSandboxEncounterDestroyer({
                ...SANDBOX_ENCOUNTER_CONFIG,
                destroyerRangeM: NAVAL_SCHOOL_CONFIG.destroyerRangeM,
              }),
            ]
          : [],
    perception: {
      enabled: phase === 4,
      lightingPreset: 'day',
      weather: 'clear',
      visibilityFactor: NAVAL_SCHOOL_CONFIG.visibilityFactor,
      difficulty: NAVAL_SCHOOL_CONFIG.difficulty,
    },
  };
}
type Check = (
  now: SimulationSnapshot,
  start: SimulationSnapshot,
  station: string,
  signal?: string,
) => boolean;
const at =
  (name: string): Check =>
  (_n, _b, station) =>
    station === name;
const signalIs =
  (name: string): Check =>
  (_n, _b, _s, signal) =>
    signal === name;
const gauge = (name: string) => `[data-gauge="${name}"]`;
const nav = (name: string) => `.station-button[data-station="${name}"]`;
const depth = gauge('depth');
const compass = gauge('heading');
const speed = gauge('speed');
const inBand = (n: SimulationSnapshot) =>
  n.diveState === 'submerged' &&
  n.submarine.depthM >= config.periscopeDepthMinM &&
  n.submarine.depthM <= config.periscopeDepthMaxM;
function lesson(
  phase: number,
  id: string,
  description: MessageKey,
  actions: InputAction[],
  highlight: string,
  complete: Check,
  skippable = true,
  repeatable = true,
  next?: string,
) {
  return {
    phase,
    id,
    title: phases[phase]!,
    description,
    actions,
    highlight,
    complete,
    skippable,
    repeatable,
    next,
  };
}
export const lessons = [
  lesson(0, 'orbit', 'school.orbit', [], '', signalIs('orbit')),
  lesson(0, 'zoom', 'school.zoom', [], '', signalIs('zoom')),
  lesson(0, 'chase', 'school.chase', ['cycleCamera'], '.context-row', signalIs('chase')),
  lesson(0, 'free', 'school.free', ['toggleFreeRoam'], nav('external'), at('external')),
  lesson(0, 'bridge', 'school.bridge', ['stationBridge'], nav('bridge'), at('bridge')),
  lesson(0, 'command', 'school.command', ['stationCommand'], nav('command'), at('command')),
  lesson(0, 'dial', 'school.dial', [], '.instrument .mode-toggle', signalIs('dial')),
  lesson(
    0,
    'pause',
    'school.pause',
    ['togglePause'],
    '[data-hud="pause-button"]',
    signalIs('menu'),
  ),
  lesson(
    1,
    'ahead',
    'school.ahead',
    ['speedUp'],
    speed,
    (n) => n.submarine.speedMps > 0 && n.submarine.targetSpeedMps > 0,
  ),
  lesson(
    1,
    'slow',
    'school.slow',
    ['speedDown'],
    speed,
    (n, b) => n.submarine.targetSpeedMps < b.submarine.targetSpeedMps,
  ),
  lesson(
    1,
    'course',
    'school.course',
    ['turnPort', 'turnStarboard'],
    compass,
    (n, b) => n.submarine.targetHeadingDeg !== b.submarine.targetHeadingDeg,
  ),
  lesson(
    1,
    'rudder',
    'school.rudder',
    ['rudderPort', 'rudderStarboard'],
    compass,
    (n) => n.submarine.steering?.mode === 'manual' && n.submarine.steering.rudderOrderDeg !== 0,
  ),
  lesson(1, 'chart', 'school.chart', ['stationChart'], nav('chart'), at('chart')),
  lesson(
    1,
    'plot',
    'school.plot',
    [],
    '.chart-tools',
    (n) => !!n.submarine.route?.waypoints.length,
  ),
  lesson(
    1,
    'pilot',
    'school.pilot',
    ['speedUp'],
    '.chart-tools',
    (n) => !!n.submarine.route?.engaged && n.submarine.targetSpeedMps > 0,
  ),
  lesson(
    2,
    'dive',
    'school.dive',
    ['orderDive'],
    depth,
    (n) => n.submarine.targetDepthM > config.dive.minSubmergedDepthM && n.diveState !== 'surfaced',
  ),
  lesson(
    2,
    'trim',
    'school.trim',
    ['depthUp', 'depthDown'],
    depth,
    (n, b) => n.submarine.targetDepthM > 0 && n.submarine.targetDepthM !== b.submarine.targetDepthM,
  ),
  lesson(
    2,
    'band',
    'school.band',
    ['orderPeriscopeDepth'],
    depth,
    (n) => inBand(n) && n.submarine.targetDepthM === config.dive.minSubmergedDepthM,
  ),
  lesson(
    2,
    'scope',
    'school.scope',
    ['stationPeriscope', 'togglePeriscope'],
    nav('periscope'),
    (n, _b, s) => s === 'periscope' && n.submarine.periscopeExtension >= 1 && inBand(n),
  ),
  lesson(
    2,
    'surface',
    'school.surface',
    ['stationCommand', 'orderSurface'],
    depth,
    (n) => n.diveState === 'surfaced' && n.submarine.targetDepthM === 0,
  ),
  lesson(
    3,
    'spot',
    'school.spot',
    ['stationBridge', 'binoculars'],
    nav('bridge'),
    signalIs('binoculars'),
  ),
  lesson(3, 'tubes', 'school.tubes', ['stationWeapons'], nav('weapons'), at('weapons')),
  lesson(
    3,
    'doors',
    'school.doors',
    ['toggleTorpedoDoor'],
    '.panel-weapons .card-actions',
    (n) => n.submarine.torpedoDoorState === 'OPEN',
  ),
  lesson(
    3,
    'fire',
    'school.fire',
    ['launchTorpedo'],
    '.tube-rows',
    (n, b) =>
      (n.submarine.torpedoSystem?.launchedCount ?? 0) >
      (b.submarine.torpedoSystem?.launchedCount ?? 0),
  ),
  lesson(
    3,
    'reload',
    'school.reload',
    ['timeFaster'],
    '.tube-rows',
    (n, _b, s) =>
      s === 'weapons' &&
      !!n.submarine.torpedoSystem?.launchedCount &&
      n.submarine.torpedoSystem.loadedCount === n.submarine.torpedoSystem.bowTubes.length,
  ),
  lesson(3, 'gun', 'school.gun', ['stationDeckGun'], nav('deckGun'), at('deckGun')),
  lesson(
    3,
    'shot',
    'school.shot',
    ['fireDeckGun'],
    '[data-deck-gun="fire-btn"]',
    (n, b) => (n.submarine.deckGun?.shotsFired ?? 0) > (b.submarine.deckGun?.shotsFired ?? 0),
  ),
  lesson(
    4,
    'evade',
    'school.evade',
    ['crashDive'],
    depth,
    (n) => n.submarine.depthM > config.periscopeDepthMaxM,
  ),
  lesson(
    4,
    'ping',
    'school.ping',
    ['stationHydrophone'],
    nav('hydrophone'),
    (n, b, s) => s === 'hydrophone' && (n.asdicPings?.at(-1)?.timeS ?? -1) > b.timeS,
  ),
  lesson(
    4,
    'turn',
    'school.turn',
    ['stationCommand', 'turnPort', 'turnStarboard'],
    compass,
    (n, b) => n.submarine.targetHeadingDeg !== b.submarine.targetHeadingDeg,
  ),
  lesson(4, 'damage', 'school.damage', [], nav('damage'), at('damage')),
  lesson(4, 'inspect', 'school.inspect', ['stationCommand'], nav('command'), at('command')),
];
const key = 'grey-wolves.school.v1';
export class School {
  #index = 0;
  readonly #completed = new Set<string>();
  hints = true;
  readonly #storage: Storage | null;
  constructor(storage: Storage | null) {
    this.#storage = storage;
    try {
      const saved = JSON.parse(storage?.getItem(key) ?? 'null') as {
        id?: string;
        hints?: boolean;
        completed?: string[];
      } | null;
      this.hints = saved?.hints !== false;
      if (Array.isArray(saved?.completed)) {
        for (const lesson of lessons)
          if (saved.completed.includes(lesson.id)) this.#completed.add(lesson.id);
      }
      this.#index =
        saved?.id === 'done'
          ? lessons.length
          : Math.max(
              0,
              lessons.findIndex((l) => l.id === saved?.id),
            );
    } catch {
      /* Storage may be disabled. */
    }
  }
  // A fresh boat needs the setup orders for exercises that depend on the previous watch.
  prepareBoat() {
    const setup: Record<string, string> = {
      command: 'bridge',
      slow: 'ahead',
      plot: 'chart',
      pilot: 'chart',
      trim: 'dive',
      scope: 'band',
      surface: 'band',
      fire: 'doors',
      reload: 'doors',
      shot: 'gun',
      ping: 'evade',
      turn: 'evade',
      inspect: 'damage',
    };
    const id = setup[this.step?.id ?? ''];
    if (id) this.#index = lessons.findIndex((l) => l.id === id);
  }
  get step() {
    return lessons[this.#index];
  }
  get index() {
    return this.#index;
  }
  start(phase: number) {
    const index = lessons.findIndex((l) => l.phase === phase);
    if (index >= 0) this.#index = index;
    this.#save();
  }
  completedIn(phase: number) {
    return lessons.filter((l) => l.phase === phase && this.#completed.has(l.id)).length;
  }
  hasPassed(id: string) {
    return this.#completed.has(id);
  }
  get remaining() {
    return lessons.length - this.#completed.size;
  }
  restart() {
    this.#completed.clear();
    this.start(0);
  }
  resume() {
    if (this.step) return;
    this.#index = Math.max(
      0,
      lessons.findIndex((l) => !this.#completed.has(l.id)),
    );
  }
  advance(success = true) {
    if (success && this.step) this.#completed.add(this.step.id);
    const next = this.step?.next;
    if (next) this.#index = lessons.findIndex((l) => l.id === next);
    else if (this.step) this.#index++;
    this.#save();
  }
  toggleHints() {
    this.hints = !this.hints;
    this.#save();
  }
  #save() {
    try {
      this.#storage?.setItem(
        key,
        JSON.stringify({
          id: this.step?.id ?? 'done',
          hints: this.hints,
          completed: [...this.#completed],
        }),
      );
    } catch {
      /* Keep the in-memory checkpoint. */
    }
  }
}
