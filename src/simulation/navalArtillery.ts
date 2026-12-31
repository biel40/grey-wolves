import { createBoatHarm, NO_BOATS, type Boat, type BoatHarm } from './boats.ts';
import {
  DEFAULT_ARTILLERY_IMPACT_CONFIG,
  classifyShipDamageZone,
  resolveShipShellImpact,
  type ArtilleryImpactConfig,
  type ShipDamageZone,
} from './artilleryImpacts.ts';
import {
  applyMountDamage,
  computeMountMuzzleWorld,
  DEFAULT_DECK_GUN_CONFIG,
  DEFAULT_FLAK_CONFIG,
  stepArtilleryMount,
  type ArtilleryBlockReason,
  type ArtilleryMountConfig,
  type ArtilleryMountState,
  type MountMuzzleWorld,
  type PlatformWorldPose,
} from './artilleryMount.ts';
import {
  createBallisticShell,
  DEFAULT_PROJECTILE_CONFIG,
  solveBallisticAim,
  stepBallisticProjectiles,
  type BallisticProjectileConfig,
  type BallisticShellState,
} from './artilleryProjectiles.ts';
import {
  EMPTY_TARGET_ACQUISITION,
  evaluateDynamicAccuracy,
  stepTargetAcquisition,
  ZERO_BATTERY_COMBAT_STATS,
  type BatteryCombatStats,
  type DynamicAccuracySolution,
  type TargetAcquisitionState,
} from './combatAccuracy.ts';
import { DEFAULT_NAVAL_ARTILLERY_CONFIG, type NavalArtilleryConfig } from './config.ts';
import type { EncounterState } from './encounters.ts';
import { DEG_TO_RAD, RAD_TO_DEG, clamp, moveToward, shortestHeadingDeltaDeg } from './math.ts';
import { structuralWeaponLost } from './shipStructure.ts';
import {
  applySubmarineNearMiss,
  applySubmarineShellHit,
  type SubmarineCombatDamageState,
  type SubmarineHitSurfaceKind,
  type SubmarineHitZone,
  type SubmarineSubsystemId,
} from './submarineDamage.ts';
import type { WeaponFireBlockReason } from './targetingSystem.ts';
import type { ImpactEvent, NavalShipState, ShipClass, SubmarineState, Vec2 } from './types.ts';
import {
  getVesselClassConfig,
  type ArtilleryLayout,
  type GunMountLayout,
} from './vesselClasses.ts';
import type { VesselPerceptionConfig } from './vesselPerception.ts';
import { DEFAULT_WAVE_COMPONENTS, type WaveComponent } from './waves.ts';

/**
 * Reusable naval artillery component (pure TypeScript, deterministic, arcade).
 *
 * A battery belongs to one ship whose class declares an `ArtilleryLayout`. Each mount runs a
 * small availability state machine (`STOWED`, `TRAINING`, `READY`, `RELOADING`, `DISABLED`),
 * trains and elevates at finite rates and fires simulated shells that fly a fixed-speed arc
 * to an aim point chosen when fired. Nothing is instantaneous: the battery needs a visible
 * training delay before its first shot, every hit needs a shell in flight, and a shell only
 * strikes the submarine if the boat is still under the impact point, surfaced, on arrival.
 *
 * Fire control is non-omniscient: in normal play guns lay on the ship's own perception
 * estimate (visual contact only) and only while a hostile engagement exists. Dispersion
 * shrinks shot by shot (bracketing). No real ballistics or fire-control tables.
 */

export const GUN_MOUNT_STATUSES = ['STOWED', 'TRAINING', 'READY', 'RELOADING', 'DISABLED'] as const;
export type GunMountStatus = (typeof GUN_MOUNT_STATUSES)[number];

/** `auto`: engagement rules decide; `engage`/`hold`: development overrides. */
export type ArtilleryControlMode = 'auto' | 'engage' | 'hold';

export interface GunMountState {
  readonly id: string;
  readonly status: GunMountStatus;
  /** Training offset from the mount's rest facing, deg (positive = clockwise). */
  readonly trainOffsetDeg: number;
  readonly elevationDeg: number;
  /** Remaining reload time, s (0 = loaded). */
  readonly cooldownS: number;
  readonly shotsFired: number;
  readonly lastFiredAtS: number | null;
  /** Per-barrel last-fired timestamps for independent twin-turret recoil (length = barrel count). */
  readonly barrelLastFiredAtS?: readonly (number | null)[];
  /** Knocked out by hull damage (stays out for the rest of the run unless repaired by debug). */
  readonly disabled: boolean;
}

export interface ShipArtilleryState {
  readonly shipId: string;
  /** Ship spawn generation the battery belongs to (a respawn gets a fresh battery). */
  readonly spawnGeneration: number;
  readonly control: ArtilleryControlMode;
  /** True while the battery may lay guns on a target. */
  readonly engaged: boolean;
  readonly engagedSinceS: number | null;
  /** Point the guns are laid on (fire-control aim point), m. */
  readonly targetM: Vec2 | null;
  /** Entity currently engaged (if any). */
  readonly selectedTargetId?: string | null;
  /** Horizontal distance from ship center to the current target, m. */
  readonly rangeToTargetM?: number | null;
  /** Shots fired at the current target (drives bracketing & acquisition). */
  readonly salvo: number;
  /** Progressive target acquisition & smoothed velocity-lead state. */
  readonly acquisition?: TargetAcquisitionState;
  /** Latest dynamic accuracy & dispersion solution while engaged. */
  readonly accuracy?: DynamicAccuracySolution | null;
  /** Cumulative gunnery hit/miss/damage statistics for debugging and balance validation. */
  readonly stats?: BatteryCombatStats;
  /** Diagnostic explanation when the battery is not currently firing. */
  readonly fireBlockReason?: WeaponFireBlockReason;
  readonly mounts: readonly GunMountState[];
}

export interface ShellPoint {
  readonly x: number;
  /** Height above mean sea level, m. */
  readonly y: number;
  readonly z: number;
}

export interface ShellState {
  readonly id: number;
  readonly shipId: string;
  readonly mountId: string;
  readonly launchM: ShellPoint;
  readonly impactM: Vec2;
  readonly firedAtS: number;
  readonly flightS: number;
  /** Visual arc height above the straight launch-impact line at mid flight, m. */
  readonly apexM: number;
  /** Live 3D RK2 ballistic projectile state (present on all destroyer battery shells). */
  readonly ballistic?: BallisticShellState;
  /** True when spawned via exact debug command (exact midships hit test). */
  readonly exact?: boolean;
}

export type ArtilleryEventKind =
  | 'fire'
  | 'waterImpact'
  | 'submarineHit'
  | 'shipHit'
  | 'reloadStart'
  | 'reloadComplete'
  | 'deployStart'
  | 'fireBlocked';

/** Retained for `eventRetentionS` so renderers and audio never miss one. */
export interface ArtilleryEvent {
  readonly id: number;
  readonly kind: ArtilleryEventKind;
  readonly timeS: number;
  readonly shipId: string;
  readonly mountId: string;
  readonly shellId: number;
  /** Muzzle (fire) or impact position, m. */
  readonly positionM: Vec2;
  readonly heightM: number;
  /** World bearing of the barrel at the shot, deg (fire only). */
  readonly bearingDeg?: number;
  /** World elevation of the barrel at the shot, deg (ballistic fire). */
  readonly elevationDeg?: number;
  /** Caliber in mm (e.g. 88 for Type VIIC deck gun, 120 for destroyer 4.7-in). */
  readonly caliberMm?: number;
  /** Active barrel index within a multi-barrel mount (0 = single or port barrel, 1 = starboard). */
  readonly barrelIndex?: number;
  /** Ship class of the firing vessel (enables per-class audiovisual profiles). */
  readonly shipClass?: ShipClass;
  /** Entity struck (submarineHit / shipHit). */
  readonly targetId?: string;
  /** Hull integrity removed from the submarine (submarineHit) or target ship (shipHit). */
  readonly damage?: number;
  /** Ship-local 3D hit coordinates for localized VFX & scars (shipHit / submarineHit). */
  readonly localX?: number;
  readonly localY?: number;
  readonly localZ?: number;
  /** World-space outward surface normal at the exact collision point. */
  readonly normalX?: number;
  readonly normalY?: number;
  readonly normalZ?: number;
  readonly damageZone?: ShipDamageZone;
  readonly subHitZone?: SubmarineHitZone;
  /** Direct hull vs superficial external element hit (submarineHit). */
  readonly subSurfaceKind?: SubmarineHitSurfaceKind;
  /** Primary submarine system fault triggered by this hit (submarineHit). */
  readonly subFaultKind?: 'none' | 'engines' | 'steering' | 'diving' | 'periscope';
  readonly affectedSubsystems?: readonly SubmarineSubsystemId[];
  /** True when a water impact detonated within near-miss blast range of the submarine. */
  readonly nearMiss?: boolean;
  /** Normalized shock intensity in (0, 1] for a near-miss water blast. */
  readonly nearMissIntensity?: number;
  readonly fireIgnited?: boolean;
  /** True if the impact opened a waterline / hull flooding breach. */
  readonly floodingAdded?: boolean;
  /** Reason a fire request was blocked (fireBlocked). */
  readonly blockReason?: ArtilleryBlockReason;
}

/** Development command (dev panels and tests). */
export type ArtilleryDebugAction =
  'auto' | 'engage' | 'hold' | 'fire' | 'disableMount' | 'repairMount' | 'resetStats';

export interface ArtilleryDebugCommand {
  readonly shipId: string;
  readonly action: ArtilleryDebugAction;
  /** Mount for fire/disable/repair (fire: first able mount bearing on the target if omitted). */
  readonly mountId?: string;
  /** Fire target; the submarine's true position when omitted (debug only). */
  readonly targetM?: Vec2;
  /** Fire without dispersion. */
  readonly exact?: boolean;
}

export const SUBMARINE_TARGET_ID = 'submarine';

export function artilleryLayoutFor(ship: NavalShipState): ArtilleryLayout | undefined {
  return getVesselClassConfig(ship.shipClass).artillery;
}

function createMount(layout: GunMountLayout): GunMountState {
  const barrels = layout.barrels ?? 1;
  return Object.freeze({
    id: layout.id,
    status: 'STOWED',
    trainOffsetDeg: 0,
    elevationDeg: 0,
    cooldownS: 0,
    shotsFired: 0,
    lastFiredAtS: null,
    barrelLastFiredAtS: Object.freeze(Array.from({ length: barrels }, () => null)),
    disabled: false,
  });
}

export function createShipArtillery(ship: NavalShipState): ShipArtilleryState | null {
  const layout = artilleryLayoutFor(ship);
  if (!layout) return null;
  return Object.freeze({
    shipId: ship.id,
    spawnGeneration: ship.spawnGeneration ?? 0,
    control: 'auto',
    engaged: false,
    engagedSinceS: null,
    targetM: null,
    selectedTargetId: null,
    rangeToTargetM: null,
    salvo: 0,
    acquisition: EMPTY_TARGET_ACQUISITION,
    accuracy: null,
    stats: ZERO_BATTERY_COMBAT_STATS,
    fireBlockReason: 'noValidTarget',
    mounts: Object.freeze(layout.mounts.map(createMount)),
  });
}

/** One battery per armed ship; respawned ships get a fresh one, removed ships lose theirs. */
export function syncArtilleryBatteries(
  batteries: readonly ShipArtilleryState[],
  ships: readonly NavalShipState[],
): readonly ShipArtilleryState[] {
  let changed = false;
  const out: ShipArtilleryState[] = [];
  for (const ship of ships) {
    if (!artilleryLayoutFor(ship)) continue;
    const existing = batteries.find((b) => b.shipId === ship.id);
    if (existing && existing.spawnGeneration === (ship.spawnGeneration ?? 0)) {
      out.push(existing);
    } else {
      const fresh = createShipArtillery(ship);
      if (fresh) out.push(fresh);
      changed = true;
    }
  }
  if (!changed && out.length === batteries.length) return batteries;
  return Object.freeze(out);
}

/** Destroyed, sinking or disabled ships cannot fight their guns. */
export function shipCanFight(ship: NavalShipState): boolean {
  if (ship.damageState === 'heavilyDamaged' || ship.damageState === 'sunk') return false;
  const s = ship.ai?.state;
  return s !== 'DISABLED' && s !== 'SINKING' && s !== 'DESTROYED';
}

/** A hostile engagement: valid target selected, responding to an active encounter, or FSM `ENGAGING`. */
export function inHostileEngagement(
  ship: NavalShipState,
  encounters: readonly EncounterState[],
): boolean {
  if (ship.affiliation !== 'hostile') return false;
  if (ship.targeting?.selectedTarget) return true;
  if (ship.ai?.state === 'ENGAGING') return true;
  return encounters.some(
    (e) =>
      e.phase === 'ACTIVE' &&
      e.responders.some((r) => r.shipId === ship.id && r.status !== 'unavailable'),
  );
}

/** The ship's own visual contact estimate (never the true submarine position). */
export function visualContactEstimate(
  ship: NavalShipState,
  config: NavalArtilleryConfig = DEFAULT_NAVAL_ARTILLERY_CONFIG,
): Vec2 | null {
  const p = ship.perception;
  if (!p || (p.level !== 'ALERTED' && p.level !== 'TRACKING')) return null;
  if (p.visualSignal < config.minVisualSignal) return null;
  return p.estimatedDatumM;
}

/** Ship-local to world XZ (same convention as torpedo impacts). */
function localToWorld(ship: NavalShipState, localX: number, localZ: number): Vec2 {
  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  return {
    x: ship.positionM.x + localX * cosH + localZ * sinH,
    z: ship.positionM.z - localX * sinH + localZ * cosH,
  };
}

function bearingDeg(from: Vec2, to: Vec2): number {
  return Math.atan2(to.x - from.x, to.z - from.z) * RAD_TO_DEG;
}

/** World muzzle position of a mount for a given training offset, elevation and twin barrel index. */
export function muzzlePosition(
  ship: NavalShipState,
  layout: ArtilleryLayout,
  mount: GunMountLayout,
  trainOffsetDeg: number,
  elevationDeg: number,
  barrelIndex = 0,
): ShellPoint & { readonly bearingDeg: number } {
  const base = localToWorld(ship, mount.localX, mount.localZ);
  const worldBearing = ship.headingDeg + mount.facingDeg + trainOffsetDeg;
  const b = worldBearing * DEG_TO_RAD;
  const e = elevationDeg * DEG_TO_RAD;
  const barrelLen = mount.barrelLengthM ?? layout.barrelLengthM;
  const horizontal = barrelLen * Math.cos(e);
  const barrels = mount.barrels ?? 1;
  const lateralOffsetM =
    barrels > 1 && mount.barrelSpacingM
      ? (barrelIndex % barrels === 0 ? -0.5 : 0.5) * mount.barrelSpacingM
      : 0;
  return {
    x: base.x + Math.sin(b) * horizontal + Math.cos(b) * lateralOffsetM,
    y: mount.baseHeightM + layout.trunnionHeightM + barrelLen * Math.sin(e),
    z: base.z + Math.cos(b) * horizontal - Math.sin(b) * lateralOffsetM,
    bearingDeg: worldBearing,
  };
}

/** Shell position at `timeS` (uses live 3D ballistic pose when present, else legacy arc). */
export function shellPositionAt(
  shell: ShellState,
  timeS: number,
  out: { x: number; y: number; z: number },
): number {
  const b = shell.ballistic;
  if (b) {
    const simNow = shell.firedAtS + b.ageS;
    const dt = clamp(timeS - simNow, -0.15, 0.15);
    out.x = b.positionM.x + b.velocityMps.x * dt;
    out.y = b.positionM.y + b.velocityMps.y * dt;
    out.z = b.positionM.z + b.velocityMps.z * dt;
    return clamp(b.ageS / Math.max(0.05, shell.flightS), 0, 0.98);
  }
  const u = clamp((timeS - shell.firedAtS) / Math.max(1e-3, shell.flightS), 0, 1);
  out.x = shell.launchM.x + (shell.impactM.x - shell.launchM.x) * u;
  out.z = shell.launchM.z + (shell.impactM.z - shell.launchM.z) * u;
  out.y = shell.launchM.y * (1 - u) + 4 * shell.apexM * u * (1 - u);
  return u;
}

/** Deterministic Box-Muller standard normal pair clamped to [-2.8, 2.8] (no extreme outliers). */
function gaussianPair(
  seed: number,
  shipHash: number,
  shotIndex: number,
): readonly [number, number] {
  const u1 = Math.max(1e-6, rand(seed, shipHash, shotIndex * 2 + 13));
  const u2 = rand(seed, shipHash, shotIndex * 2 + 14);
  const mag = Math.sqrt(-2 * Math.log(u1));
  const ang = 2 * Math.PI * u2;
  return [clamp(mag * Math.cos(ang), -2.8, 2.8), clamp(mag * Math.sin(ang), -2.8, 2.8)];
}

/** Deterministic hash -> [0, 1). */
function rand(seed: number, a: number, b: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(a + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f) ^ Math.imul(b + 7, 0x165667b1);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function hashId(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Axis-aligned test in a hull's frame: is `p` inside the hull footprint (plus margin)? */
function insideFootprint(
  p: Vec2,
  center: Vec2,
  headingDeg: number,
  halfLengthM: number,
  halfBeamM: number,
  marginM: number,
): boolean {
  const rad = headingDeg * DEG_TO_RAD;
  const dx = p.x - center.x;
  const dz = p.z - center.z;
  const along = dx * Math.sin(rad) + dz * Math.cos(rad);
  const across = dx * Math.cos(rad) - dz * Math.sin(rad);
  return Math.abs(along) <= halfLengthM + marginM && Math.abs(across) <= halfBeamM + marginM;
}

/** True when shells can strike the submarine (casing/tower above water, not already lost). */
export function submarineExposed(
  submarine: SubmarineState,
  config: NavalArtilleryConfig = DEFAULT_NAVAL_ARTILLERY_CONFIG,
): boolean {
  return !submarine.pressure?.imploded && submarine.depthM <= config.maxHittableKeelDepthM;
}

/** Mode/disable/repair commands apply immediately (also while paused); `fire` waits for a step. */
export function applyArtilleryControl(
  batteries: readonly ShipArtilleryState[],
  command: ArtilleryDebugCommand,
): readonly ShipArtilleryState[] {
  const idx = batteries.findIndex((b) => b.shipId === command.shipId);
  const battery = batteries[idx];
  if (!battery || command.action === 'fire') return batteries;
  let next: ShipArtilleryState = battery;
  if (command.action === 'auto' || command.action === 'engage' || command.action === 'hold') {
    next = Object.freeze({ ...battery, control: command.action });
  } else if (command.action === 'resetStats') {
    next = Object.freeze({ ...battery, stats: ZERO_BATTERY_COMBAT_STATS });
  } else {
    const disabled = command.action === 'disableMount';
    next = Object.freeze({
      ...battery,
      mounts: Object.freeze(
        battery.mounts.map((m) =>
          command.mountId === undefined || m.id === command.mountId
            ? Object.freeze({ ...m, disabled, ...(disabled ? {} : { status: 'STOWED' as const }) })
            : m,
        ),
      ),
    });
  }
  const out = [...batteries];
  out[idx] = next;
  return Object.freeze(out);
}

export interface ArtilleryStepInput {
  readonly batteries: readonly ShipArtilleryState[];
  readonly shells: readonly ShellState[];
  /** Live ballistic projectiles in flight (player deck gun & future ballistic mounts). */
  readonly ballisticShells?: readonly BallisticShellState[];
  readonly events: readonly ArtilleryEvent[];
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly allies?: readonly Boat[];
  readonly encounters: readonly EncounterState[];
  /** Torpedo impacts; those stamped `timeS` disable nearby mounts. */
  readonly impacts: readonly ImpactEvent[];
  readonly fireCommands: readonly ArtilleryDebugCommand[];
  /** True when the player issued a fire command for the submarine deck gun this tick. */
  readonly deckGunFireRequested?: boolean;
  readonly flakFireRequested?: boolean;
  readonly flakConfig?: ArtilleryMountConfig;
  /** Submarine surfaced design draught, m (defaults to 4.74 m for Type VIIC). */
  readonly surfacedDraughtM?: number;
  readonly deckGunConfig?: ArtilleryMountConfig;
  readonly projectileConfig?: BallisticProjectileConfig;
  readonly impactConfig?: ArtilleryImpactConfig;
  /** Active perception configuration (visibility, weather, difficulty) for dynamic gunnery accuracy. */
  readonly perception?: VesselPerceptionConfig;
  /** Shared ocean wave spectrum used for sea-state accuracy and dynamic water impacts. */
  readonly waves?: readonly WaveComponent[];
  readonly timeS: number;
  readonly dtS: number;
  readonly nextShellId: number;
  readonly nextEventId: number;
}

export interface ArtilleryStepResult {
  readonly batteries: readonly ShipArtilleryState[];
  readonly shells: readonly ShellState[];
  readonly ballisticShells: readonly BallisticShellState[];
  readonly events: readonly ArtilleryEvent[];
  /** Ships updated with any localized ballistic shell damage this tick. */
  readonly ships: readonly NavalShipState[];
  /** Updated submarine deck gun mount state (undefined if submarine had none). */
  readonly deckGun: ArtilleryMountState | undefined;
  readonly flak: ArtilleryMountState | undefined;
  /** Hull integrity the submarine lost this tick. */
  readonly submarineDamage: number;
  /** Immediate water ingress (flooding fraction) added by direct shell hits this tick. */
  readonly submarineFloodingAdded: number;
  /** Structural stress jump added by direct shell hits this tick. */
  readonly submarineStressAdded: number;
  readonly submarineCombatDamage: SubmarineCombatDamageState | undefined;
  readonly alliedHarm: ReadonlyMap<string, BoatHarm>;
  readonly nextShellId: number;
  readonly nextEventId: number;
}

/** Builds the exact 3D Babylon-matching world pose of the submarine (including waves & trim). */
export function submarinePlatformPose(
  sub: SubmarineState,
  surfacedDraughtM = 4.74,
): PlatformWorldPose {
  const sea = sub.seaMotion;
  return {
    x: sub.positionM.x,
    y: -sub.depthM + surfacedDraughtM + (sea?.heaveM ?? 0),
    z: sub.positionM.z,
    headingRad: sub.headingDeg * DEG_TO_RAD,
    pitchRad: sub.dive.pitchDeg * DEG_TO_RAD + (sea?.pitchRad ?? 0),
    rollRad: -sub.dive.rollDeg * DEG_TO_RAD + (sea?.rollRad ?? 0),
  };
}

/**
 * The deck gun shell as it leaves `muzzle`, with the boat's own way added. Shared by the shot that
 * is really fired and by the sight's predicted fall of shot, so the two can never disagree.
 */
export function createDeckGunShell(
  sub: SubmarineState,
  muzzle: MountMuzzleWorld,
  id: number,
  timeS: number,
  gunConfig: ArtilleryMountConfig,
  projectileConfig: BallisticProjectileConfig,
): BallisticShellState {
  const headingRad = sub.headingDeg * DEG_TO_RAD;
  return createBallisticShell(
    {
      id,
      ownerId: SUBMARINE_TARGET_ID,
      mountId: gunConfig.id,
      ...(gunConfig.maxFlightS ? { maxFlightS: gunConfig.maxFlightS } : {}),
      caliberMm: gunConfig.caliberMm,
      positionM: muzzle.position,
      direction: muzzle.direction,
      muzzleVelocityMps: gunConfig.muzzleVelocityMps,
      platformVx: Math.sin(headingRad) * sub.speedMps,
      platformVz: Math.cos(headingRad) * sub.speedMps,
      dragCoeffPerM: gunConfig.dragCoeffPerM,
      shellPower: gunConfig.shellPower,
      firedAtS: timeS,
    },
    projectileConfig,
  );
}

interface StepContext {
  readonly config: NavalArtilleryConfig;
  readonly projectileConfig: BallisticProjectileConfig;
  readonly perception: VesselPerceptionConfig | undefined;
  readonly waves: readonly WaveComponent[];
  readonly timeS: number;
  /** Boats at sea, the player's first. */
  readonly boats: readonly Boat[];
  readonly shells: ShellState[];
  readonly events: ArtilleryEvent[];
  readonly statsDelta: Map<
    string,
    { shots: number; directHits: number; waterImpacts: number; shipHits: number; damage: number }
  >;
  nextShellId: number;
  nextEventId: number;
}

function getStatsDelta(ctx: StepContext, shipId: string) {
  let d = ctx.statsDelta.get(shipId);
  if (!d) {
    d = { shots: 0, directHits: 0, waterImpacts: 0, shipHits: 0, damage: 0 };
    ctx.statsDelta.set(shipId, d);
  }
  return d;
}

/** Fast approximate ballistic elevation (deg) for continuous barrel training between shots. */
function estimateBallisticElevationDeg(
  rangeM: number,
  launchY: number,
  targetY: number,
  cfg: NavalArtilleryConfig,
  projCfg: BallisticProjectileConfig,
): number {
  const r = Math.max(40, rangeM);
  const v = Math.max(80, cfg.muzzleVelocityMps);
  const t = r / (v * (1 - clamp(cfg.dragCoeffPerM * r * 0.45, 0, 0.35)));
  const elevRad = Math.atan2(targetY - launchY + 0.5 * projCfg.gravityMps2 * t * t, r);
  return clamp(elevRad * RAD_TO_DEG, 0.5, cfg.maxElevationDeg);
}

/** Spawns a genuine 3D RK2 ballistic shell from a destroyer mount with Gaussian angular dispersion. */
function spawnBallisticEnemyShell(
  ctx: StepContext,
  ship: NavalShipState,
  mountId: string,
  muzzle: ShellPoint & { readonly bearingDeg: number },
  targetM: Vec2,
  targetY: number,
  accuracy: DynamicAccuracySolution,
  shipHash: number,
  shotIndex: number,
  exact = false,
  caliberMm?: number,
  shellPower?: number,
  barrelIndex = 0,
): void {
  const cfg = ctx.config;
  if (ctx.shells.length >= cfg.maxShells) return;
  const effCaliber = caliberMm ?? cfg.caliberMm;
  const effPower = shellPower ?? cfg.shellPower;

  const shipRad = ship.headingDeg * DEG_TO_RAD;
  const shipVx = Math.sin(shipRad) * ship.speedMps;
  const shipVz = Math.cos(shipRad) * ship.speedMps;

  const aimSol = solveBallisticAim(
    muzzle,
    { x: targetM.x, y: targetY, z: targetM.z },
    cfg.muzzleVelocityMps,
    cfg.dragCoeffPerM,
    shipVx,
    shipVz,
    ctx.projectileConfig,
  );

  const rangeM = Math.max(80, Math.hypot(targetM.x - muzzle.x, targetM.z - muzzle.z));
  let finalAzim = aimSol.azimuthRad;
  let finalElev = aimSol.elevationRad;

  if (!exact) {
    const [gLat, gVert] = gaussianPair(cfg.seed, shipHash, shotIndex);
    finalAzim += (gLat * accuracy.sigmaLateralM) / rangeM;
    finalElev = clamp(finalElev + (gVert * accuracy.sigmaVerticalM) / rangeM, -0.15, 0.72);
  }

  const cosE = Math.cos(finalElev);
  const direction = Object.freeze({
    x: Math.sin(finalAzim) * cosE,
    y: Math.sin(finalElev),
    z: Math.cos(finalAzim) * cosE,
  });

  const shellId = ctx.nextShellId++;
  const ballistic = createBallisticShell(
    {
      id: shellId,
      ownerId: ship.id,
      mountId,
      caliberMm: effCaliber,
      positionM: muzzle,
      direction,
      muzzleVelocityMps: cfg.muzzleVelocityMps,
      platformVx: shipVx,
      platformVz: shipVz,
      dragCoeffPerM: cfg.dragCoeffPerM,
      shellPower: effPower,
      firedAtS: ctx.timeS,
      maxFlightS: cfg.maxFlightS,
    },
    ctx.projectileConfig,
  );

  ctx.shells.push(
    Object.freeze({
      id: shellId,
      shipId: ship.id,
      mountId,
      launchM: Object.freeze({ x: muzzle.x, y: muzzle.y, z: muzzle.z }),
      impactM: Object.freeze({ x: targetM.x, z: targetM.z }),
      firedAtS: ctx.timeS,
      flightS: aimSol.flightS,
      apexM: aimSol.apexM,
      ballistic,
      ...(exact ? { exact: true } : {}),
    }),
  );
  getStatsDelta(ctx, ship.id).shots++;
  ctx.events.push(
    Object.freeze({
      id: ctx.nextEventId++,
      kind: 'fire',
      timeS: ctx.timeS,
      shipId: ship.id,
      mountId,
      shellId,
      positionM: Object.freeze({ x: muzzle.x, z: muzzle.z }),
      heightM: muzzle.y,
      bearingDeg: finalAzim * RAD_TO_DEG,
      elevationDeg: finalElev * RAD_TO_DEG,
      caliberMm: effCaliber,
      barrelIndex,
      shipClass: ship.shipClass,
    }),
  );
}

function stepBattery(
  ctx: StepContext,
  battery: ShipArtilleryState,
  ship: NavalShipState,
  encounters: readonly EncounterState[],
  impacts: readonly ImpactEvent[],
  fireCommands: readonly ArtilleryDebugCommand[],
  dtS: number,
): ShipArtilleryState {
  const cfg = ctx.config;
  const boat =
    ctx.boats.find((b) => b.id === ship.targeting?.selectedTarget?.entityId) ?? ctx.boats[0]!;
  const layout = artilleryLayoutFor(ship);
  if (!layout) return battery;
  const canFight = shipCanFight(ship);
  const shipHash = hashId(ship.id);

  // Target selection: consume independent TargetingSystem in auto mode (never raw player coords
  // without visual lock; never fires guns at submerged targets). Debug `engage` may fall back.
  let rawTarget: Vec2 | null = null;
  let targetEntityId: string | null = null;
  let positionKind: 'known' | 'estimated' = 'known';
  let visualSignal = ship.perception?.visualSignal ?? 0;
  let fireBlockReason: WeaponFireBlockReason = 'noValidTarget';

  if (!canFight) {
    fireBlockReason = 'observerIncapacitated';
  } else if (battery.control === 'hold') {
    fireBlockReason = 'weaponsHold';
  } else if (battery.control === 'engage') {
    const sel = ship.targeting?.selectedTarget;
    const estimate = sel && sel.hasVisualLock ? sel.aimPositionM : visualContactEstimate(ship, cfg);
    rawTarget =
      estimate ?? (submarineExposed(boat.submarine, cfg) ? boat.submarine.positionM : null);
    targetEntityId = rawTarget ? (sel?.entityId ?? boat.id) : null;
    positionKind = sel?.positionKind ?? 'known';
    visualSignal = Math.max(visualSignal, rawTarget ? 0.85 : 0);
    fireBlockReason = rawTarget ? 'none' : 'targetSubmergedForGuns';
  } else if (ship.targeting !== undefined) {
    const sel = ship.targeting.selectedTarget;
    if (!sel) {
      fireBlockReason =
        ship.targeting.invalidReason === 'targetSubmerged'
          ? 'targetSubmergedForGuns'
          : 'noValidTarget';
    } else if (!sel.hasVisualLock || sel.recommendedWeapon !== 'guns') {
      fireBlockReason =
        sel.hasSubmergedTrack || sel.estimatedDepthM > cfg.maxHittableKeelDepthM
          ? 'targetSubmergedForGuns'
          : 'noVisualSolution';
    } else if (sel.entityId === boat.id && !submarineExposed(boat.submarine, cfg)) {
      fireBlockReason = 'targetSubmergedForGuns';
    } else {
      rawTarget = sel.aimPositionM;
      targetEntityId = sel.entityId;
      positionKind = sel.positionKind;
      fireBlockReason = 'none';
    }
  } else if (inHostileEngagement(ship, encounters)) {
    const estimate = visualContactEstimate(ship, cfg);
    if (estimate && submarineExposed(boat.submarine, cfg)) {
      rawTarget = estimate;
      targetEntityId = boat.id;
      positionKind = 'estimated';
      fireBlockReason = 'none';
    } else {
      fireBlockReason = submarineExposed(boat.submarine, cfg)
        ? 'noVisualSolution'
        : 'targetSubmergedForGuns';
    }
  }

  const engaged = rawTarget !== null;
  const engagedSinceS = engaged ? (battery.engaged ? battery.engagedSinceS : ctx.timeS) : null;
  const rawRangeM = rawTarget
    ? Math.hypot(rawTarget.x - ship.positionM.x, rawTarget.z - ship.positionM.z)
    : 0;

  // Step progressive target acquisition (builds under visual lock, degrades smoothly on loss).
  const prevAcquisition = battery.acquisition ?? EMPTY_TARGET_ACQUISITION;
  let acquisition = stepTargetAcquisition(
    {
      previous: prevAcquisition,
      hasVisualLock: engaged,
      targetId: targetEntityId,
      aimM: rawTarget,
      rangeM: rawRangeM,
      visualSignal,
      ship,
      submarine: boat.submarine,
      ...(ctx.perception ? { perception: ctx.perception } : {}),
      shotsFiredThisTick: 0,
      retargetResetM: cfg.retargetResetM,
      dtS,
    },
    cfg.accuracy,
  );

  // Compute dynamic accuracy solution (used for both firing dispersion and debug telemetry).
  const accuracy = engaged
    ? evaluateDynamicAccuracy(
        {
          ship,
          submarine: boat.submarine,
          rangeM: rawRangeM,
          acquisition,
          positionKind,
          ...(ctx.perception ? { perception: ctx.perception } : {}),
          waves: ctx.waves,
        },
        cfg.accuracy,
      )
    : null;

  // Fire-control aim refinement: as rangefinding/spotting converges, remove initial sighting datum bias
  // and lead the submarine's smoothed observed velocity (zero homing; imperfect on sudden turns).
  let target: Vec2 | null = rawTarget;
  if (rawTarget && accuracy) {
    let aimX = rawTarget.x;
    let aimZ = rawTarget.z;
    if (targetEntityId === boat.id && submarineExposed(boat.submarine, cfg)) {
      aimX = rawTarget.x + (boat.submarine.positionM.x - rawTarget.x) * accuracy.aimConvergence;
      aimZ = rawTarget.z + (boat.submarine.positionM.z - rawTarget.z) * accuracy.aimConvergence;
      const estFlightS = clamp(
        rawRangeM / Math.max(120, cfg.muzzleVelocityMps * 0.9),
        0.3,
        cfg.maxFlightS,
      );
      aimX += acquisition.trackedVelocityMps.x * estFlightS * accuracy.leadQuality;
      aimZ += acquisition.trackedVelocityMps.z * estFlightS * accuracy.leadQuality;
    }
    target = { x: aimX, z: aimZ };
  }

  // Target aim height above waterline (mid-casing of the exposed Type VIIC silhouette).
  const subOriginY = 4.74 - boat.submarine.depthM + (boat.submarine.seaMotion?.heaveM ?? 0);
  const targetAimY = clamp(subOriginY + 1.05, 0.25, 1.45);

  let salvo = engaged && battery.engaged ? battery.salvo : 0;
  if (
    rawTarget &&
    battery.targetM &&
    Math.hypot(rawTarget.x - battery.targetM.x, rawTarget.z - battery.targetM.z) >
      cfg.retargetResetM
  ) {
    salvo = 0;
  }
  const mayFire =
    engaged && engagedSinceS !== null && ctx.timeS - engagedSinceS >= cfg.firstShotDelayS;

  // Torpedo/shell damage this tick knocks out mounts near the hit.
  const hits = impacts.filter((ev) => ev.targetId === ship.id && ev.timeS === ctx.timeS);

  const mounts: GunMountState[] = [];
  let enabledCount = 0;
  let bearingCount = 0;
  let laidCount = 0;
  let firedOrReady = false;
  let sawTooClose = false;
  let sawOutOfRange = false;
  let shotsFiredThisTick = 0;

  for (let i = 0; i < battery.mounts.length; i++) {
    const prev = battery.mounts[i]!;
    const mLayout = layout.mounts.find((m) => m.id === prev.id);
    if (!mLayout) {
      mounts.push(prev);
      continue;
    }
    const disabled =
      prev.disabled ||
      hits.some((h) => Math.abs(h.localZ - mLayout.localZ) <= cfg.mountDisableRadiusM) ||
      structuralWeaponLost(ship, mLayout.localZ, 'gunnery');
    let cooldownS = Math.max(0, prev.cooldownS - dtS);
    if (engaged && !battery.engaged) {
      // Stagger the battery so mounts do not fire in lockstep.
      cooldownS = Math.max(cooldownS, i * cfg.staggerS);
    }
    let trainOffsetDeg = prev.trainOffsetDeg;
    let elevationDeg = prev.elevationDeg;
    let shotsFired = prev.shotsFired;
    let lastFiredAtS = prev.lastFiredAtS;
    const barrels = mLayout.barrels ?? 1;
    let barrelLastFiredAtS: readonly (number | null)[] =
      prev.barrelLastFiredAtS && prev.barrelLastFiredAtS.length === barrels
        ? prev.barrelLastFiredAtS
        : Object.freeze(Array.from({ length: barrels }, () => prev.lastFiredAtS));
    let status: GunMountStatus;

    // Forced debug shot: snaps the mount onto the target (never from a knocked-out gun).
    const forced = fireCommands.find(
      (c) => c.shipId === ship.id && (c.mountId === undefined || c.mountId === prev.id),
    );

    if (!canFight || disabled) {
      status = 'DISABLED';
    } else {
      enabledCount++;
      const base = localToWorld(ship, mLayout.localX, mLayout.localZ);
      const aimAt = forced ? (forced.targetM ?? boat.submarine.positionM) : target;
      let desiredOffset = 0;
      let desiredElevation = 0;
      let bearsOnTarget = false;
      let rangeM = 0;
      if (aimAt) {
        rangeM = Math.hypot(aimAt.x - base.x, aimAt.z - base.z);
        if (rangeM < cfg.minRangeM) sawTooClose = true;
        if (rangeM > cfg.maxRangeM) sawOutOfRange = true;
        const rel = shortestHeadingDeltaDeg(
          ship.headingDeg + mLayout.facingDeg,
          bearingDeg(base, aimAt),
        );
        bearsOnTarget =
          Math.abs(rel) <= mLayout.arcHalfDeg && rangeM >= cfg.minRangeM && rangeM <= cfg.maxRangeM;
        if (bearsOnTarget) {
          bearingCount++;
          desiredOffset = rel;
          desiredElevation = estimateBallisticElevationDeg(
            rangeM,
            mLayout.baseHeightM + layout.trunnionHeightM,
            targetAimY,
            cfg,
            ctx.projectileConfig,
          );
        }
      }

      const forcedHere =
        forced !== undefined &&
        bearsOnTarget &&
        (forced.mountId !== undefined ||
          // Unnamed mount: only the first able mount bearing on the target takes the shot.
          !mounts.some((m) => m.lastFiredAtS === ctx.timeS));
      if (forcedHere && aimAt) {
        trainOffsetDeg = desiredOffset;
        elevationDeg = desiredElevation;
        const barrelIndex = prev.shotsFired % barrels;
        const muzzle = muzzlePosition(
          ship,
          layout,
          mLayout,
          trainOffsetDeg,
          elevationDeg,
          barrelIndex,
        );
        const shotIndex = prev.shotsFired * 16 + i;
        const shotAcc =
          accuracy ??
          evaluateDynamicAccuracy(
            {
              ship,
              submarine: boat.submarine,
              rangeM,
              acquisition,
              positionKind: 'known',
              ...(ctx.perception ? { perception: ctx.perception } : {}),
              waves: ctx.waves,
            },
            cfg.accuracy,
          );
        spawnBallisticEnemyShell(
          ctx,
          ship,
          prev.id,
          muzzle,
          aimAt,
          targetAimY,
          shotAcc,
          shipHash,
          shotIndex,
          Boolean(forced.exact),
          mLayout.caliberMm,
          mLayout.shellPower,
          barrelIndex,
        );
        shotsFired++;
        shotsFiredThisTick++;
        lastFiredAtS = ctx.timeS;
        const nextBarrels = [...barrelLastFiredAtS];
        nextBarrels[barrelIndex] = ctx.timeS;
        barrelLastFiredAtS = Object.freeze(nextBarrels);
        const reloadScale = (layout.reloadScale ?? 1) * (mLayout.reloadScale ?? 1);
        cooldownS = cfg.reloadS * reloadScale;
        status = 'RELOADING';
        firedOrReady = true;
      } else {
        const trainRate = cfg.trainRateDegPerS * (layout.trainRateScale ?? 1);
        trainOffsetDeg = moveToward(trainOffsetDeg, desiredOffset, trainRate * dtS);
        elevationDeg = moveToward(elevationDeg, desiredElevation, cfg.elevationRateDegPerS * dtS);
        const laid =
          bearsOnTarget &&
          Math.abs(trainOffsetDeg - desiredOffset) <= cfg.aimToleranceDeg &&
          Math.abs(elevationDeg - desiredElevation) <= cfg.aimToleranceDeg;
        if (laid) laidCount++;
        if (engaged && laid && mayFire && cooldownS <= 0 && aimAt && accuracy) {
          const barrelIndex = prev.shotsFired % barrels;
          const muzzle = muzzlePosition(
            ship,
            layout,
            mLayout,
            trainOffsetDeg,
            elevationDeg,
            barrelIndex,
          );
          const shotIndex = prev.shotsFired * 16 + i;
          spawnBallisticEnemyShell(
            ctx,
            ship,
            prev.id,
            muzzle,
            aimAt,
            targetAimY,
            accuracy,
            shipHash,
            shotIndex,
            false,
            mLayout.caliberMm,
            mLayout.shellPower,
            barrelIndex,
          );
          salvo++;
          shotsFired++;
          shotsFiredThisTick++;
          lastFiredAtS = ctx.timeS;
          const nextBarrels = [...barrelLastFiredAtS];
          nextBarrels[barrelIndex] = ctx.timeS;
          barrelLastFiredAtS = Object.freeze(nextBarrels);
          const reloadScale = (layout.reloadScale ?? 1) * (mLayout.reloadScale ?? 1);
          cooldownS =
            (cfg.reloadS + rand(cfg.seed, shipHash, shotIndex + 7919) * cfg.reloadJitterS) *
            reloadScale;
          status = 'RELOADING';
          firedOrReady = true;
        } else if (!engaged || !bearsOnTarget) {
          const atRest = trainOffsetDeg === 0 && elevationDeg === 0;
          status = atRest ? (cooldownS > 0 ? 'RELOADING' : 'STOWED') : 'TRAINING';
        } else if (!laid) {
          status = 'TRAINING';
        } else {
          if (cooldownS <= 0 && mayFire) firedOrReady = true;
          status = cooldownS > 0 ? 'RELOADING' : 'READY';
        }
      }
    }

    mounts.push(
      Object.freeze({
        id: prev.id,
        status,
        trainOffsetDeg,
        elevationDeg,
        cooldownS,
        shotsFired,
        lastFiredAtS,
        barrelLastFiredAtS,
        disabled,
      }),
    );
  }

  // Apply fall-of-shot spotting acquisition bonus for salvos fired this tick.
  if (shotsFiredThisTick > 0 && engaged) {
    acquisition = stepTargetAcquisition(
      {
        previous: acquisition,
        hasVisualLock: true,
        targetId: targetEntityId,
        aimM: rawTarget,
        rangeM: rawRangeM,
        visualSignal,
        ship,
        submarine: boat.submarine,
        ...(ctx.perception ? { perception: ctx.perception } : {}),
        shotsFiredThisTick,
        retargetResetM: cfg.retargetResetM,
        dtS: 0,
      },
      cfg.accuracy,
    );
  }

  if (engaged) {
    if (enabledCount === 0) fireBlockReason = 'allMountsDisabled';
    else if (firedOrReady) fireBlockReason = 'none';
    else if (bearingCount === 0) {
      fireBlockReason = sawTooClose ? 'tooClose' : sawOutOfRange ? 'outOfRange' : 'blindArc';
    } else if (laidCount === 0) {
      fireBlockReason = 'training';
    } else if (!mayFire) {
      fireBlockReason = 'firstShotDelay';
    } else {
      fireBlockReason = 'reloading';
    }
  } else if (canFight && enabledCount === 0) {
    fireBlockReason = 'allMountsDisabled';
  }

  const prevStats = battery.stats ?? ZERO_BATTERY_COMBAT_STATS;
  const delta = ctx.statsDelta.get(battery.shipId);
  const stats: BatteryCombatStats = delta
    ? Object.freeze({
        shotsFired: prevStats.shotsFired + delta.shots,
        directHits: prevStats.directHits + delta.directHits,
        waterImpacts: prevStats.waterImpacts + delta.waterImpacts,
        shipHits: prevStats.shipHits + delta.shipHits,
        totalDamageDealt: prevStats.totalDamageDealt + delta.damage,
      })
    : prevStats;

  return Object.freeze({
    shipId: battery.shipId,
    spawnGeneration: battery.spawnGeneration,
    control: battery.control,
    engaged,
    engagedSinceS,
    targetM: target ? Object.freeze({ x: target.x, z: target.z }) : null,
    selectedTargetId: targetEntityId,
    rangeToTargetM: engaged ? rawRangeM : null,
    salvo,
    acquisition,
    accuracy,
    stats,
    fireBlockReason,
    mounts: Object.freeze(mounts),
  });
}

/** Lands every shell whose flight ended: submarine, then other hulls, else open water. */
function resolveLandings(
  ctx: StepContext,
  inFlight: readonly ShellState[],
  ships: readonly NavalShipState[],
): { remaining: ShellState[]; damage: number } {
  const cfg = ctx.config;
  const sub = ctx.boats[0]!.submarine;
  const exposed = submarineExposed(sub, cfg);
  const remaining: ShellState[] = [];
  let damage = 0;
  for (const shell of inFlight) {
    if (shell.firedAtS + shell.flightS > ctx.timeS) {
      remaining.push(shell);
      continue;
    }
    const p = shell.impactM;
    let kind: ArtilleryEventKind = 'waterImpact';
    let targetId: string | undefined;
    let heightM = 0;
    if (
      exposed &&
      insideFootprint(
        p,
        sub.positionM,
        sub.headingDeg,
        cfg.submarineHalfLengthM,
        cfg.submarineHalfBeamM,
        cfg.hitMarginM,
      )
    ) {
      kind = 'submarineHit';
      targetId = SUBMARINE_TARGET_ID;
      heightM = 1.5;
      damage += cfg.hullHitDamage;
    } else {
      const struck = ships.find(
        (s) =>
          s.id !== shell.shipId &&
          s.damageState !== 'sunk' &&
          insideFootprint(p, s.positionM, s.headingDeg, s.hull.halfLengthM, s.hull.halfBeamM, 0),
      );
      if (struck) {
        kind = 'shipHit';
        targetId = struck.id;
        heightM = struck.hull.freeboardM;
      }
    }
    ctx.events.push(
      Object.freeze({
        id: ctx.nextEventId++,
        kind,
        timeS: ctx.timeS,
        shipId: shell.shipId,
        mountId: shell.mountId,
        shellId: shell.id,
        positionM: p,
        heightM,
        ...(targetId ? { targetId } : {}),
        ...(kind === 'submarineHit' ? { damage: cfg.hullHitDamage } : {}),
      }),
    );
  }
  return { remaining, damage };
}

/**
 * Advances every battery, fires new shells and lands finished ones. Shells already in the air
 * keep flying even if their ship is lost (each one was seen and heard firing).
 */
export function stepNavalArtillery(
  input: ArtilleryStepInput,
  config: NavalArtilleryConfig = DEFAULT_NAVAL_ARTILLERY_CONFIG,
): ArtilleryStepResult {
  const projCfg = input.projectileConfig ?? DEFAULT_PROJECTILE_CONFIG;
  const impCfg = input.impactConfig ?? DEFAULT_ARTILLERY_IMPACT_CONFIG;
  const gunCfg = input.deckGunConfig ?? DEFAULT_DECK_GUN_CONFIG;
  const draughtM = input.surfacedDraughtM ?? 4.74;
  const waves = input.waves ?? DEFAULT_WAVE_COMPONENTS;

  const allies = input.allies ?? NO_BOATS;
  const boats: readonly Boat[] = [
    { id: SUBMARINE_TARGET_ID, submarine: input.submarine },
    ...allies,
  ];
  const harm = new Map<string, BoatHarm>();
  const harmTo = (boat: Boat): BoatHarm => {
    let record = harm.get(boat.id);
    if (!record) harm.set(boat.id, (record = createBoatHarm(boat.submarine)));
    return record;
  };
  const own = harmTo(boats[0]!);

  const ctx: StepContext = {
    config,
    projectileConfig: projCfg,
    perception: input.perception,
    waves,
    timeS: input.timeS,
    boats,
    shells: [],
    events: input.events.filter((e) => input.timeS - e.timeS <= config.eventRetentionS),
    statsDelta: new Map(),
    nextShellId: input.nextShellId,
    nextEventId: input.nextEventId,
  };

  // Partition enemy shells into legacy synthetic shells (unit-test compatibility) and 3D ballistic shells.
  const legacyShells: ShellState[] = [];
  const enemyBallisticMeta = new Map<number, ShellState>();
  const enemyBallisticIn: BallisticShellState[] = [];
  for (let i = 0; i < input.shells.length; i++) {
    const sh = input.shells[i];
    if (!sh) continue;
    if (sh.ballistic) {
      enemyBallisticMeta.set(sh.id, sh);
      enemyBallisticIn.push(sh.ballistic);
    } else {
      legacyShells.push(sh);
    }
  }

  const landed = resolveLandings(ctx, legacyShells, input.ships);
  ctx.shells.push(...landed.remaining);

  own.hull += landed.damage;
  let ships: readonly NavalShipState[] = input.ships;
  let mutableShips: NavalShipState[] | null = null;
  const shellHitDisableZ: Array<{ readonly shipId: string; readonly localZ: number }> = [];

  // Step 3D ballistic enemy destroyer shells through the shared RK2 + 3D hull/tower/wave collider!
  if (enemyBallisticIn.length > 0) {
    const steppedEnemy = stepBallisticProjectiles(
      enemyBallisticIn,
      ships,
      input.submarine,
      Math.max(0, input.timeS - input.dtS),
      input.dtS,
      projCfg,
      waves,
      allies,
    );
    for (let i = 0; i < steppedEnemy.active.length; i++) {
      const b = steppedEnemy.active[i];
      if (!b) continue;
      const meta = enemyBallisticMeta.get(b.id);
      if (meta) {
        ctx.shells.push(Object.freeze({ ...meta, ballistic: b }));
      }
    }
    for (let i = 0; i < steppedEnemy.impacts.length; i++) {
      const imp = steppedEnemy.impacts[i];
      if (!imp) continue;
      const sh = imp.projectile;
      const meta = enemyBallisticMeta.get(sh.id);
      const sd = getStatsDelta(ctx, sh.ownerId);
      if (imp.kind === 'water') {
        sd.waterImpacts++;
        let nearMiss = false;
        let nearMissIntensity = 0;
        let affectedSubsystems: readonly SubmarineSubsystemId[] | undefined;
        for (const boat of boats) {
          const sub = boat.submarine;
          if (sub.pressure?.imploded || sub.depthM > 18 || sh.ownerId === boat.id) continue;
          const distM = Math.hypot(
            imp.positionM.x - sub.positionM.x,
            imp.positionM.z - sub.positionM.z,
          );
          const taken = harmTo(boat);
          const nm = applySubmarineNearMiss(
            {
              damage: taken.combat,
              pressure: sub.pressure,
              distanceM: distM,
              shellPower: sh.shellPower,
              timeS: input.timeS,
            },
            config.submarineDamage,
          );
          if (nm.triggered) {
            taken.combat = nm.damage;
            taken.hull += nm.hullDamage;
            taken.flooding += nm.floodingAdded;
            taken.stress += nm.stressAdded;
            // The event feeds the player's own alarms, lamps and camera.
            if (boat !== boats[0]) continue;
            nearMiss = true;
            nearMissIntensity = nm.intensity;
            if (nm.affectedSubsystems.length > 0) affectedSubsystems = nm.affectedSubsystems;
          }
        }
        ctx.events.push(
          Object.freeze({
            id: ctx.nextEventId++,
            kind: 'waterImpact',
            timeS: input.timeS,
            shipId: sh.ownerId,
            mountId: sh.mountId,
            shellId: sh.id,
            positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
            heightM: imp.positionM.y,
            caliberMm: sh.caliberMm,
            ...(nearMiss ? { nearMiss: true, nearMissIntensity } : {}),
            ...(affectedSubsystems ? { affectedSubsystems } : {}),
          }),
        );
      } else if (imp.kind === 'submarine') {
        const boat = boats.find((b) => b.id === imp.targetId) ?? boats[0]!;
        const taken = harmTo(boat);
        const outcome = applySubmarineShellHit(
          {
            damage: taken.combat,
            pressure: boat.submarine.pressure,
            baseHullDamage: config.hullHitDamage,
            shellPower: sh.shellPower,
            localX: imp.localX ?? 0,
            localY: imp.localY ?? 1.1,
            localZ: imp.localZ ?? 0,
            ...(imp.subPart === 'external' ? { surfaceKind: 'external' as const } : {}),
            timeS: input.timeS,
            depthM: boat.submarine.depthM,
            positionM: boat.submarine.positionM,
            ...(meta?.exact ? { exactBaseDamage: true } : {}),
          },
          config.submarineDamage,
        );
        taken.combat = outcome.damage;
        taken.hull += outcome.hullDamage;
        taken.flooding += outcome.floodingAdded;
        taken.stress += outcome.stressAdded;
        sd.directHits++;
        sd.damage += outcome.hullDamage;
        ctx.events.push(
          Object.freeze({
            id: ctx.nextEventId++,
            kind: 'submarineHit',
            timeS: input.timeS,
            shipId: sh.ownerId,
            mountId: sh.mountId,
            shellId: sh.id,
            positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
            heightM: imp.positionM.y,
            caliberMm: sh.caliberMm,
            targetId: boat.id,
            damage: outcome.hullDamage,
            ...(imp.localX !== undefined ? { localX: imp.localX } : {}),
            ...(imp.localY !== undefined ? { localY: imp.localY } : {}),
            ...(imp.localZ !== undefined ? { localZ: imp.localZ } : {}),
            ...(imp.normalX !== undefined ? { normalX: imp.normalX } : {}),
            ...(imp.normalY !== undefined ? { normalY: imp.normalY } : {}),
            ...(imp.normalZ !== undefined ? { normalZ: imp.normalZ } : {}),
            subHitZone: outcome.zone,
            subSurfaceKind: outcome.surfaceKind,
            subFaultKind: outcome.faultKind,
            affectedSubsystems: outcome.affectedSubsystems,
            fireIgnited: outcome.fireIgnited,
            floodingAdded: outcome.floodingAdded > 0.01,
          }),
        );
      } else if (imp.kind === 'ship' && imp.targetId) {
        sd.shipHits++;
        const idx = ships.findIndex((s) => s.id === imp.targetId);
        const targetShip = idx >= 0 ? ships[idx] : undefined;
        if (targetShip && targetShip.damageState !== 'sunk') {
          const lx = imp.localX ?? 0;
          const ly = imp.localY ?? targetShip.hull.freeboardM * 0.5;
          const lz = imp.localZ ?? 0;
          const outcome = resolveShipShellImpact(
            targetShip,
            lx,
            ly,
            lz,
            imp.structure ?? 'hull',
            sh.shellPower,
            input.timeS,
            impCfg,
          );
          if (!mutableShips) {
            mutableShips = [...ships];
            ships = mutableShips;
          }
          mutableShips[idx] = outcome.ship;
          shellHitDisableZ.push({ shipId: targetShip.id, localZ: lz });
          ctx.events.push(
            Object.freeze({
              id: ctx.nextEventId++,
              kind: 'shipHit',
              timeS: input.timeS,
              shipId: sh.ownerId,
              mountId: sh.mountId,
              shellId: sh.id,
              positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
              heightM: imp.positionM.y,
              caliberMm: sh.caliberMm,
              targetId: targetShip.id,
              damage: outcome.integrityLoss,
              localX: lx,
              localY: ly,
              localZ: lz,
              ...(imp.normalX !== undefined ? { normalX: imp.normalX } : {}),
              ...(imp.normalY !== undefined ? { normalY: imp.normalY } : {}),
              ...(imp.normalZ !== undefined ? { normalZ: imp.normalZ } : {}),
              damageZone: outcome.zone,
              fireIgnited: outcome.fireIgnited,
              floodingAdded: outcome.floodingAdded,
            }),
          );
        }
      }
    }
  }

  // --- Player deck gun ballistic projectile stepping & localized impact resolution ---------
  const incomingBallistic = input.ballisticShells ?? [];
  const steppedProj = stepBallisticProjectiles(
    incomingBallistic,
    ships,
    input.submarine,
    Math.max(0, input.timeS - input.dtS),
    input.dtS,
    projCfg,
    waves,
    allies,
  );
  const ballisticActive: BallisticShellState[] = [...steppedProj.active];

  for (let i = 0; i < steppedProj.impacts.length; i++) {
    const imp = steppedProj.impacts[i];
    if (!imp) continue;
    const sh = imp.projectile;
    if (imp.kind === 'water') {
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'waterImpact',
          timeS: input.timeS,
          shipId: sh.ownerId,
          mountId: sh.mountId,
          shellId: sh.id,
          positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
          heightM: imp.positionM.y,
          caliberMm: sh.caliberMm,
        }),
      );
    } else if (imp.kind === 'ship' && imp.targetId) {
      const idx = ships.findIndex((s) => s.id === imp.targetId);
      const targetShip = idx >= 0 ? ships[idx] : undefined;
      if (targetShip && targetShip.damageState !== 'sunk') {
        const lx = imp.localX ?? 0;
        const ly = imp.localY ?? targetShip.hull.freeboardM * 0.5;
        const lz = imp.localZ ?? 0;
        // Light AA rounds stop at the hull. They cannot breach it or knock out naval batteries.
        const flakHit = sh.mountId === (input.flakConfig ?? DEFAULT_FLAK_CONFIG).id;
        const outcome = flakHit
          ? {
              ship: targetShip,
              zone: classifyShipDamageZone(targetShip, ly, lz, imp.structure ?? 'hull'),
              integrityLoss: 0,
              fireIgnited: false,
              floodingAdded: false,
            }
          : resolveShipShellImpact(
              targetShip,
              lx,
              ly,
              lz,
              imp.structure ?? 'hull',
              sh.shellPower,
              input.timeS,
              impCfg,
            );
        if (!flakHit) {
          if (!mutableShips) {
            mutableShips = [...ships];
            ships = mutableShips;
          }
          mutableShips[idx] = outcome.ship;
          shellHitDisableZ.push({ shipId: targetShip.id, localZ: lz });
        }
        ctx.events.push(
          Object.freeze({
            id: ctx.nextEventId++,
            kind: 'shipHit',
            timeS: input.timeS,
            shipId: sh.ownerId,
            mountId: sh.mountId,
            shellId: sh.id,
            positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
            heightM: imp.positionM.y,
            caliberMm: sh.caliberMm,
            targetId: targetShip.id,
            damage: outcome.integrityLoss,
            localX: lx,
            localY: ly,
            localZ: lz,
            damageZone: outcome.zone,
            fireIgnited: outcome.fireIgnited,
            floodingAdded: outcome.floodingAdded,
          }),
        );
      }
    } else if (imp.kind === 'submarine') {
      const boat = boats.find((b) => b.id === imp.targetId) ?? boats[0]!;
      const taken = harmTo(boat);
      const outcome = applySubmarineShellHit(
        {
          damage: taken.combat,
          pressure: boat.submarine.pressure,
          baseHullDamage: config.hullHitDamage,
          shellPower: sh.shellPower,
          localX: imp.localX ?? 0,
          localY: imp.localY ?? 1.1,
          localZ: imp.localZ ?? 0,
          timeS: input.timeS,
          depthM: boat.submarine.depthM,
          positionM: boat.submarine.positionM,
        },
        config.submarineDamage,
      );
      taken.combat = outcome.damage;
      taken.hull += outcome.hullDamage;
      taken.flooding += outcome.floodingAdded;
      taken.stress += outcome.stressAdded;
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'submarineHit',
          timeS: input.timeS,
          shipId: sh.ownerId,
          mountId: sh.mountId,
          shellId: sh.id,
          positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
          heightM: imp.positionM.y,
          caliberMm: sh.caliberMm,
          targetId: boat.id,
          damage: outcome.hullDamage,
          ...(imp.localX !== undefined ? { localX: imp.localX } : {}),
          ...(imp.localY !== undefined ? { localY: imp.localY } : {}),
          ...(imp.localZ !== undefined ? { localZ: imp.localZ } : {}),
          subHitZone: outcome.zone,
          subFaultKind: outcome.faultKind,
          fireIgnited: outcome.fireIgnited,
          floodingAdded: outcome.floodingAdded > 0.01,
        }),
      );
    }
  }

  // Both submarine mounts share the same platform, projectile pool and event sequence.
  function stepPlayerGun(
    gun: ArtilleryMountState | undefined,
    cfg: ArtilleryMountConfig,
    trigger: boolean,
  ) {
    if (!gun) return;
    if (cfg.magazine && !gun.manned && gun.state === 'INACTIVE' && !own.hull) return gun;
    // Enemy gunfire hitting the surfaced submarine can degrade deck gun condition.
    if (own.hull > 0 && gun.condition > 0) {
      gun = applyMountDamage(gun, own.hull * 1.4, cfg);
    }
    const sub = input.submarine;
    const isSurfaced =
      sub.dive.phase === 'surfaced' &&
      sub.targetDepthM === 0 &&
      !sub.dive.emergency &&
      !sub.pressure?.imploded;
    const isDiving =
      sub.dive.phase === 'preparingDive' ||
      sub.dive.phase === 'diving' ||
      sub.dive.phase === 'crashDiving' ||
      sub.targetDepthM > 0;

    const mountStep = stepArtilleryMount({
      mount: gun,
      env: { isSurfaced, isDiving, keelDepthM: sub.depthM },
      dtS: input.dtS,
      timeS: input.timeS,
      fireRequested: trigger && ballisticActive.length < projCfg.maxActiveProjectiles,
      config: cfg,
    });
    gun = mountStep.mount;

    const platform = submarinePlatformPose(sub, draughtM);
    const muzzle = computeMountMuzzleWorld(platform, gun.azimuthDeg, gun.elevationDeg, cfg);

    if (mountStep.fired && ballisticActive.length < projCfg.maxActiveProjectiles) {
      const shellId = ctx.nextShellId++;
      ballisticActive.push(createDeckGunShell(sub, muzzle, shellId, input.timeS, cfg, projCfg));
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'fire',
          timeS: input.timeS,
          shipId: SUBMARINE_TARGET_ID,
          mountId: gun.id,
          shellId,
          positionM: Object.freeze({ x: muzzle.position.x, z: muzzle.position.z }),
          heightM: muzzle.position.y,
          bearingDeg: muzzle.worldBearingDeg,
          elevationDeg: muzzle.worldElevationDeg,
          caliberMm: cfg.caliberMm,
        }),
      );
    } else if (mountStep.fireRejected && !cfg.magazine) {
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'fireBlocked',
          timeS: input.timeS,
          shipId: SUBMARINE_TARGET_ID,
          mountId: gun.id,
          shellId: 0,
          positionM: Object.freeze({ x: muzzle.position.x, z: muzzle.position.z }),
          heightM: muzzle.position.y,
          blockReason: gun.blockReason,
        }),
      );
    }

    if (mountStep.deployStarted) {
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'deployStart',
          timeS: input.timeS,
          shipId: SUBMARINE_TARGET_ID,
          mountId: gun.id,
          shellId: 0,
          positionM: Object.freeze({ x: muzzle.position.x, z: muzzle.position.z }),
          heightM: muzzle.position.y,
        }),
      );
    }
    const changing = !cfg.magazine || gun.shotsFired % cfg.magazine.size === 0;
    if (changing && mountStep.reloadStarted) {
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'reloadStart',
          timeS: input.timeS,
          shipId: SUBMARINE_TARGET_ID,
          mountId: gun.id,
          shellId: 0,
          positionM: Object.freeze({ x: muzzle.position.x, z: muzzle.position.z }),
          heightM: muzzle.position.y,
        }),
      );
    }
    if (changing && mountStep.reloadCompleted) {
      ctx.events.push(
        Object.freeze({
          id: ctx.nextEventId++,
          kind: 'reloadComplete',
          timeS: input.timeS,
          shipId: SUBMARINE_TARGET_ID,
          mountId: gun.id,
          shellId: 0,
          positionM: Object.freeze({ x: muzzle.position.x, z: muzzle.position.z }),
          heightM: muzzle.position.y,
        }),
      );
    }
    return gun;
  }
  const nextDeckGun = stepPlayerGun(
    input.submarine.deckGun,
    gunCfg,
    Boolean(input.deckGunFireRequested),
  );
  const flak = stepPlayerGun(
    input.submarine.flak,
    input.flakConfig ?? DEFAULT_FLAK_CONFIG,
    Boolean(input.flakFireRequested),
  );

  // Enemy ship batteries (direct shell hits near a destroyer mount also count toward mount knockouts).
  const combinedImpacts: readonly ImpactEvent[] =
    shellHitDisableZ.length === 0
      ? input.impacts
      : [
          ...input.impacts,
          ...shellHitDisableZ.map((h, idx) => ({
            id: -(idx + 1),
            timeS: input.timeS,
            torpedoId: 0,
            targetId: h.shipId,
            positionM: { x: 0, z: 0 },
            depthM: 0,
            localX: 0,
            localZ: h.localZ,
          })),
        ];

  const synced = syncArtilleryBatteries(input.batteries, ships);
  const batteries = synced.map((battery) => {
    const ship = ships.find((s) => s.id === battery.shipId);
    return ship
      ? stepBattery(
          ctx,
          battery,
          ship,
          input.encounters,
          combinedImpacts,
          input.fireCommands,
          input.dtS,
        )
      : battery;
  });

  const overflow = ctx.events.length - config.maxEvents;
  if (overflow > 0) ctx.events.splice(0, overflow);

  return {
    batteries: Object.freeze(batteries),
    shells: Object.freeze(ctx.shells),
    ballisticShells: Object.freeze(ballisticActive),
    events: Object.freeze(ctx.events),
    ships,
    deckGun: nextDeckGun,
    flak,
    submarineDamage: own.hull,
    submarineFloodingAdded: own.flooding,
    submarineStressAdded: own.stress,
    submarineCombatDamage: own.combat,
    alliedHarm: harm,
    nextShellId: ctx.nextShellId,
    nextEventId: ctx.nextEventId,
  };
}
