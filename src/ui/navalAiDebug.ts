import type {
  DepthChargeEvent,
  DepthChargeState,
  ShipDepthChargeRackState,
} from '../simulation/depthCharges.ts';
import type { ShipArtilleryState } from '../simulation/navalArtillery.ts';
import type { AsdicPingEvent } from '../simulation/navalDetection.ts';
import { getSubmarineSubsystems } from '../simulation/submarineDamage.ts';
import type { NavalShipState, SimulationSnapshot, Vec2 } from '../simulation/types.ts';
import { mpsToKnots } from './units.ts';

/** Optional runtime performance telemetry supplied by `GameSession` in dev mode. */
export interface NavalAiDebugPerfStats {
  readonly activeParticles: number;
  readonly simUpdateMs: number;
  readonly renderFrameMs: number;
  readonly fps: number;
}

const MAX_VISIBLE_TRANSITIONS = 8;
const MAX_VISIBLE_CONTACTS = 6;

function fmtPos(p: Vec2 | null | undefined): string {
  return p ? `(${Math.round(p.x)}, ${Math.round(p.z)}) m` : '—';
}

function fmtPct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

/**
 * Pure developer telemetry formatter for the Naval AI Debug Mode (`?aidebug`, off by default).
 * Surfaces every diagnostic required to inspect autonomous destroyer behaviour:
 * - Current FSM state & dwell/cooldowns
 * - Selected target contact, detection stimulus type, confidence & known vs estimated fix
 * - Last known position & full per-destroyer contact registry
 * - Weapon state (4.7-inch batteries & stern depth-charge racks)
 * - Exact reason a target is invalid or rejected
 * - Exact reason the destroyer is not firing guns or dropping depth charges
 * - Chronological FSM state transition history
 */
export function formatNavalAiDebugLines(
  snapshot: SimulationSnapshot,
  shipId?: string,
  perf?: NavalAiDebugPerfStats,
): readonly string[] {
  const ship = selectInspectShip(snapshot.ships, shipId);
  if (!ship) {
    return [
      'DEV · NAVAL AI DEBUG',
      'No operational naval vessels present',
      ...formatSubmarineDamageDebug(snapshot),
      ...formatDepthChargeDebug(
        undefined,
        snapshot.depthCharges ?? [],
        snapshot.depthChargeEvents ?? [],
        undefined,
      ),
      ...(perf ? [formatPerfLine(perf)] : []),
      `Entities   ships=0 · shells=${(snapshot.shells?.length ?? 0) + (snapshot.ballisticShells?.length ?? 0)} · torps=${snapshot.torpedoes.length} · depthChg=${snapshot.depthCharges?.length ?? 0}`,
    ];
  }

  const ai = ship.ai;
  const group = snapshot.groups?.find((g) => g.id === ship.groupId);
  const incident = group?.events.findLast(
    (e) =>
      e.kind === 'memberDamaged' ||
      e.kind === 'memberLost' ||
      (e.kind === 'contactShared' && !!e.reportKind),
  );
  const contact = ship.contacts?.find((c) => c.entityKind === 'submarine');
  const perc = ship.perception;
  const percCfg = snapshot.perception;
  const targeting = ship.targeting;
  const contacts = ship.contacts ?? [];
  const battery = snapshot.artillery?.find((b) => b.shipId === ship.id);
  const dcRack = snapshot.depthChargeRacks?.find((r) => r.shipId === ship.id);
  const sub = snapshot.submarine;
  const rangeToSubM = Math.hypot(
    ship.positionM.x - sub.positionM.x,
    ship.positionM.z - sub.positionM.z,
  );

  const lines: string[] = [
    `DEV · NAVAL AI — ${ship.name} [${ship.shipClass}]`,
    `Time       t=${snapshot.timeS.toFixed(1)}s · sensors=${percCfg?.enabled ? 'ON' : 'OFF'} · diff=${percCfg?.difficulty ?? '—'} · weather=${percCfg?.weather ?? percCfg?.lightingPreset ?? 'default'}`,
    `${group?.status ?? '—'} ${(group?.alertRemainingS ?? 0).toFixed(1)}s · ${incident?.reportKind ?? incident?.kind ?? '—'} @${incident?.timeS.toFixed(1) ?? '—'} · ${ai?.transitionHistory.at(-1)?.reason ?? '—'}`,
    `${perc?.level ?? '—'} · ${contact?.stimulusKind ?? '—'} ${fmtPct(contact?.confidence ?? 0)} · Δt=${contact ? (snapshot.timeS - contact.lastUpdateTimeS).toFixed(1) : '—'}s`,
    `State      ${ai?.state ?? 'IDLE'} / ASW:${ai?.aswState ?? 'PATROL'} (dwell ${(ai?.stateTimeS ?? 0).toFixed(1)}s) · ${mpsToKnots(ship.speedMps).toFixed(1)} kn · hdg ${ship.headingDeg.toFixed(0)}°`,
    `Position   ${fmtPos(ship.positionM)} · range to sub ${Math.round(rangeToSubM)} m · integrity ${fmtPct(ship.integrity ?? 1)}`,
  ];

  // Latest ASDIC active sonar ping telemetry for this destroyer
  const shipPing = findLatestShipPing(snapshot.asdicPings, ship.id);
  if (shipPing) {
    const pingAge = Math.max(0, snapshot.timeS - shipPing.timeS);
    lines.push(
      `ASDIC      last=${pingAge.toFixed(1)}s ago · cad=${shipPing.cadenceS.toFixed(1)}s · brg=${Math.round(shipPing.sweepBearingDeg)}° · rng=${Math.round(shipPing.rangeM)}m · ${shipPing.hitTarget ? `ECHO ${fmtPct(shipPing.echoStrength)}` : 'no echo'}`,
    );
  }

  // Perception sensors & environment
  if (perc) {
    lines.push(
      `Sensors    vis ${perc.visualSignal.toFixed(2)} (${Math.round(perc.effectiveVisualRangeM)}m, LOS:${perc.visualLosBlockedBy ?? 'ok'}) · ac ${perc.acousticSignal.toFixed(2)} (${Math.round(perc.effectiveAcousticRangeM)}m) · sonar ${perc.sonarSignal.toFixed(2)} (${Math.round(perc.effectiveSonarRangeM)}m)`,
      `Awareness  ${perc.level} ${fmtPct(perc.awareness)} · ch=${perc.activeChannel} · smokePlumes=${snapshot.smokePlumes?.length ?? 0} · explosions=${snapshot.explosionStimuli?.length ?? 0}`,
    );
  } else {
    lines.push(
      `Sensors    inactive · smokePlumes=${snapshot.smokePlumes?.length ?? 0} · explosions=${snapshot.explosionStimuli?.length ?? 0}`,
    );
  }

  // Selected contact & last known position
  const sel = targeting?.selectedTarget ?? null;
  if (sel) {
    lines.push(
      `Target     ${sel.entityId} [${sel.status}/${sel.hostility}] · type=${sel.stimulusKind} · conf=${fmtPct(sel.confidence)}`,
      `Fix (${sel.positionKind.toUpperCase()})  aim=${fmtPos(sel.aimPositionM)} ±${Math.round(sel.uncertaintyRadiusM)}m · lastKnown=${fmtPos(sel.lastKnownPositionM)} · estDepth=${sel.estimatedDepthM.toFixed(0)}m`,
      `TargetOK   valid (recommended weapon: ${sel.recommendedWeapon})`,
    );
  } else {
    const lastKnown = ai?.knowledge.lastKnownPositionM ?? ai?.knowledge.datumPositionM ?? null;
    lines.push(
      `Target     none · lastKnown=${fmtPos(lastKnown)} · knowledgeConf=${fmtPct(ai?.knowledge.confidence ?? 0)}`,
      `InvalidWhy ${targeting?.invalidReason ?? 'noContacts'}`,
    );
  }

  // Contact registry summary
  lines.push(`Contacts (${contacts.length}):`);
  if (contacts.length === 0) {
    lines.push('  (no contacts registered)');
  } else {
    const shown = contacts.slice(0, MAX_VISIBLE_CONTACTS);
    for (const c of shown) {
      const idText = c.entityId ?? 'unidentified';
      const ch = c.activeStimuli.length > 0 ? c.activeStimuli.join('+') : c.stimulusKind;
      lines.push(
        `  ${c.contactId} [${c.status}/${c.hostility}] id=${idText} · ${ch} · ${fmtPct(c.confidence)} · hits=${c.consecutiveHits ?? 0} · age=${(c.ageS ?? 0).toFixed(1)}s · last=${fmtPos(c.lastKnownPositionM)} ±${Math.round(c.uncertaintyRadiusM)}m`,
      );
    }
  }

  // Rejected candidate reasons (helpful when smoke/allies/submerged contacts exist)
  const rejected = (targeting?.candidates ?? []).filter((c) => !c.valid);
  if (rejected.length > 0) {
    lines.push('Rejected targets:');
    for (const r of rejected.slice(0, 3)) {
      lines.push(
        `  ${r.contactId} (${r.entityId ?? 'unknown'}) -> ${r.invalidReason} [conf ${fmtPct(r.confidence)}, ${r.hostility}]`,
      );
    }
  }

  // Weapon status, dynamic accuracy, acquisition & cumulative hit-rate telemetry
  lines.push(...formatArtilleryDebug(battery, targeting?.gunBlockReason));
  lines.push(...formatSubmarineDamageDebug(snapshot));
  lines.push(
    ...formatDepthChargeDebug(
      dcRack,
      snapshot.depthCharges ?? [],
      snapshot.depthChargeEvents ?? [],
      targeting?.depthChargeBlockReason,
    ),
  );
  if (perf) lines.push(formatPerfLine(perf));
  lines.push(
    `Entities   ships=${snapshot.ships.length} · shells=${(snapshot.shells?.length ?? 0) + (snapshot.ballisticShells?.length ?? 0)} · torps=${snapshot.torpedoes.length} · depthChg=${snapshot.depthCharges?.length ?? 0} · asdicPings=${snapshot.asdicPings?.length ?? 0}`,
  );

  // Chronological FSM transitions
  const history = ai?.transitionHistory ?? [];
  lines.push(`Transitions (${history.length}):`);
  if (history.length === 0) {
    lines.push('  (no transitions yet)');
  } else {
    for (const tr of history.slice(-MAX_VISIBLE_TRANSITIONS)) {
      const trig = tr.triggerKind ? `/${tr.triggerKind}` : '';
      lines.push(
        `  ${tr.timeS.toFixed(1).padStart(5)}s  ${tr.from} -> ${tr.to} (${tr.reason}${trig})`,
      );
    }
  }

  return lines;
}

function selectInspectShip(
  ships: readonly NavalShipState[],
  shipId?: string,
): NavalShipState | undefined {
  if (shipId) {
    const found = ships.find((s) => s.id === shipId);
    if (found) return found;
  }
  return ships.find((s) => s.role !== 'merchant') ?? ships[0];
}

function formatArtilleryDebug(
  battery: ShipArtilleryState | undefined,
  targetingBlockReason: string | undefined,
): string[] {
  if (!battery) return ['Guns       none'];
  const reason = battery.fireBlockReason ?? targetingBlockReason ?? 'noValidTarget';
  const mounts = battery.mounts.map((m) => `${m.id}:${m.status}`).join(' ');
  const acq = battery.acquisition;
  const acc = battery.accuracy;
  const stats = battery.stats;
  const resolved = (stats?.directHits ?? 0) + (stats?.waterImpacts ?? 0);
  const hitRatePct = resolved > 0 ? ((stats!.directHits / resolved) * 100).toFixed(1) : '0.0';
  const out = [
    `Guns       [${battery.control}] engaged=${battery.engaged ? 'yes' : 'no'} · salvo=${battery.salvo} · target=${battery.selectedTargetId ?? 'none'} · range=${typeof battery.rangeToTargetM === 'number' ? `${Math.round(battery.rangeToTargetM)}m` : '—'} · notFiring=${reason}`,
    `  mounts   ${mounts}`,
    `Acquisit.  ${acq?.stage ?? 'NONE'} (${fmtPct(acq?.progress ?? 0)}) · exposed=${(acq?.exposureTimeS ?? 0).toFixed(1)}s · lostFor=${(acq?.timeSinceContactS ?? 0).toFixed(1)}s`,
  ];
  if (acc) {
    const f = acc.factors;
    out.push(
      `Accuracy   pHit=${fmtPct(acc.hitProbability)} · σV=${acc.sigmaVerticalM.toFixed(1)}m σL=${acc.sigmaLateralM.toFixed(1)}m σR≈${acc.sigmaRangeApproxM.toFixed(0)}m · lead=${fmtPct(acc.leadQuality)}`,
      `  factors  dist=${fmtPct(f.distanceFactor)} acq=${fmtPct(f.acquisitionFactor)} vis=${fmtPct(f.visibilityFactor)} sea=${fmtPct(f.seaStateFactor)} mot=${fmtPct(f.targetMotionFactor)} cond=${fmtPct(f.attackerConditionFactor)} exp=${f.exposureFactor.toFixed(2)}x diff=${f.difficultyFactor.toFixed(2)}x`,
    );
  } else {
    out.push('Accuracy   pHit=0% (no active firing solution)');
  }
  out.push(
    `CombatStat shots=${stats?.shotsFired ?? 0} · directHits=${stats?.directHits ?? 0} · waterHits=${stats?.waterImpacts ?? 0} · hitRate=${hitRatePct}% · dmg=${fmtPct(stats?.totalDamageDealt ?? 0)}`,
  );
  return out;
}

function formatSubmarineDamageDebug(snapshot: SimulationSnapshot): string[] {
  const sub = snapshot.submarine;
  const p = sub.pressure;
  const d = sub.damage;
  const subs = getSubmarineSubsystems(d);
  const hullPct = fmtPct(p?.hullIntegrity ?? 1);
  const floodPct = fmtPct(p?.flooding ?? 0);
  const colliderActive = !p?.imploded && sub.depthM <= 6.5;
  const fmtSub = (k: keyof typeof subs): string =>
    `${fmtPct(subs[k].health)}(${subs[k].status[0]!.toUpperCase()})`;
  const out = [
    `SubDamage  hull=${hullPct} · flood=${floodPct} · stress=${p?.stressLevel ?? 'none'} · collider=${colliderActive ? 'EXPOSED(3D)' : 'SUBMERGED'} · hits=${d?.hitCount ?? 0} dc=${d?.depthChargeHitCount ?? 0} nm=${d?.nearMissCount ?? 0} · fire=${fmtPct(d?.fireIntensity ?? 0)} · leak=${((d?.leakRatePerS ?? 0) * 100).toFixed(2)}%/s`,
    `  subsys1  hull=${fmtSub('pressureHull')} wt=${fmtSub('watertightness')} dsl=${fmtSub('dieselEngines')} elcM=${fmtSub('electricMotors')} bat=${fmtSub('batteries')}`,
    `  subsys2  rud=${fmtSub('rudders')} scp=${fmtSub('periscopes')} hyd=${fmtSub('hydrophones')} torp=${fmtSub('torpedoTubes')} elec=${fmtSub('electricalSystems')}`,
  ];
  const blast = sub.blastDynamics;
  if (blast && (blast.phase !== 'idle' || blast.totalBlastCount > 0)) {
    out.push(
      `BlastHydro ${blast.phase} (#${blast.totalBlastCount}) · disp=${blast.episodeDisplacementM.toFixed(2)}m · imp=${fmtPct(blast.lastImpulseIntensity)} · vib=${fmtPct(blast.structuralVibration)} · autoSupp=hdg:${fmtPct(blast.headingSuppression)}/dep:${fmtPct(blast.depthSuppression)}`,
      `  motion   roll=${blast.rollDeg.toFixed(1)}°(pk ${blast.peakRollDeg.toFixed(1)}°) pitch=${blast.pitchDeg.toFixed(1)}°(pk ${blast.peakPitchDeg.toFixed(1)}°) yaw=${blast.yawRateDegPerS.toFixed(2)}°/s · v=(${blast.surgeVelMps.toFixed(2)}, ${blast.swayVelMps.toFixed(2)}, ${blast.heaveDriftVelMps.toFixed(2)})m/s`,
    );
  }
  return out;
}

function formatDepthChargeDebug(
  rack: ShipDepthChargeRackState | undefined,
  charges: readonly DepthChargeState[],
  events: readonly DepthChargeEvent[],
  targetingBlockReason: string | undefined,
): string[] {
  let dep = 0;
  let sub = 0;
  let act = 0;
  for (let i = 0; i < charges.length; i++) {
    const st = charges[i]?.state;
    if (st === 'DEPLOYED') dep++;
    else if (st === 'SUBMERGED') sub++;
    else if (st === 'ACTIVE') act++;
  }
  const counts = `live=${charges.length}(D:${dep}/S:${sub}/A:${act})`;
  const out: string[] = [];
  if (!rack) {
    out.push(`DepthChg   none · ${counts}`);
  } else {
    const reason = rack.fireBlockReason ?? targetingBlockReason ?? 'noValidTarget';
    out.push(
      `DepthChg   ${rack.status} · ammo=${rack.ammoRemaining}/${rack.maxAmmo} · cd=${rack.salvoCooldownS.toFixed(1)}s · ${counts} · notDropping=${reason}`,
    );
  }
  // Surface latest detonation origin, radial damage breakdown & faults produced.
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (!ev || ev.kind !== 'detonation') continue;
    const faults = ev.affectedSubsystems?.length ? ev.affectedSubsystems.join(',') : 'none';
    out.push(
      `LastBlast  origin=${fmtPos(ev.positionM)} @ ${ev.depthM.toFixed(0)}m (int ${(ev.intensity ?? 1).toFixed(2)}) · dist=${ev.distanceToSubM !== undefined ? `${ev.distanceToSubM.toFixed(1)}m` : '—'}`,
      `  radial   dmg=${fmtPct(ev.damage ?? 0)} · comp=${fmtPct(ev.shockFactor ?? 0)} · phys=${fmtPct(ev.physicalImpulse ?? 0)} · av=${fmtPct(ev.audiovisualIntensity ?? 0)} · faults=${faults}`,
    );
    break;
  }
  return out;
}

function findLatestShipPing(
  pings: readonly AsdicPingEvent[] | undefined,
  shipId: string,
): AsdicPingEvent | null {
  if (!pings || pings.length === 0) return null;
  for (let i = pings.length - 1; i >= 0; i--) {
    const p = pings[i];
    if (p && p.shipId === shipId) return p;
  }
  return null;
}

function formatPerfLine(perf: NavalAiDebugPerfStats): string {
  return `Perf       fps=${perf.fps.toFixed(0)} · sim=${perf.simUpdateMs.toFixed(2)}ms · render=${perf.renderFrameMs.toFixed(2)}ms · particles=${perf.activeParticles}`;
}
