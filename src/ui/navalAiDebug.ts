import type { ShipDepthChargeRackState } from '../simulation/depthCharges.ts';
import type { ShipArtilleryState } from '../simulation/navalArtillery.ts';
import type { NavalShipState, SimulationSnapshot, Vec2 } from '../simulation/types.ts';
import { mpsToKnots } from './units.ts';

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
): readonly string[] {
  const ship = selectInspectShip(snapshot.ships, shipId);
  if (!ship) {
    return ['DEV · NAVAL AI DEBUG', 'No operational naval vessels present'];
  }

  const ai = ship.ai;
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
    `State      ${ai?.state ?? 'IDLE'} (dwell ${(ai?.stateTimeS ?? 0).toFixed(1)}s) · ${mpsToKnots(ship.speedMps).toFixed(1)} kn · hdg ${ship.headingDeg.toFixed(0)}°`,
    `Position   ${fmtPos(ship.positionM)} · range to sub ${Math.round(rangeToSubM)} m · integrity ${fmtPct(ship.integrity ?? 1)}`,
  ];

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
        `  ${c.contactId} [${c.status}/${c.hostility}] id=${idText} · ${ch} · ${fmtPct(c.confidence)} · last=${fmtPos(c.lastKnownPositionM)} ±${Math.round(c.uncertaintyRadiusM)}m`,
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

  // Weapon status & explicit fire-block reasons
  lines.push(...formatArtilleryDebug(battery, targeting?.gunBlockReason));
  lines.push(
    ...formatDepthChargeDebug(
      dcRack,
      snapshot.depthCharges?.length ?? 0,
      targeting?.depthChargeBlockReason,
    ),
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
  return [
    `Guns       [${battery.control}] engaged=${battery.engaged ? 'yes' : 'no'} · salvo=${battery.salvo} · notFiring=${reason}`,
    `  mounts   ${mounts}`,
  ];
}

function formatDepthChargeDebug(
  rack: ShipDepthChargeRackState | undefined,
  activeCharges: number,
  targetingBlockReason: string | undefined,
): string[] {
  if (!rack) return ['DepthChg   none'];
  const reason = rack.fireBlockReason ?? targetingBlockReason ?? 'noValidTarget';
  return [
    `DepthChg   ${rack.status} · ammo=${rack.ammoRemaining}/${rack.maxAmmo} · cd=${rack.salvoCooldownS.toFixed(1)}s · sinking=${activeCharges} · notDropping=${reason}`,
  ];
}
