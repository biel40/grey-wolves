import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type { EncounterState } from '../simulation/encounters.ts';
import type { ArtilleryDebugCommand, ShipArtilleryState } from '../simulation/navalArtillery.ts';
import type { Command, NavalShipState, SimulationSnapshot, Vec2 } from '../simulation/types.ts';
import { setText } from './dom.ts';
import { mpsToKnots } from './units.ts';

const REFRESH_S = 0.1;
const MAX_HISTORY = 8;
const MAX_EVENTS = 6;

export interface EncounterDebugHost {
  readonly issue: (command: Command) => void;
  readonly restart: () => void;
  readonly toggleFreeRoam: () => void;
}

function fmtPos(p: Vec2 | null | undefined): string {
  return p ? `(${p.x.toFixed(0)}, ${p.z.toFixed(0)})` : '—';
}

function fmtTime(t: number | null | undefined): string {
  return t === null || t === undefined ? '—' : `${t.toFixed(1)}s`;
}

/**
 * Development-only encounter inspector (`?encounter`): trigger the encounter manually, sink
 * the trigger ship through the real damage path, restart the scenario, and watch event
 * reception, responder state and FSM transition history. The artillery row exercises the
 * responder's deck guns without the enemy AI (engage/hold override, test shots at the
 * submarine, knocking out and repairing mounts). Dynamically imported only in DEV;
 * dev panels are English only (see docs/PROJECT_STATE.md).
 */
export class EncounterDebugPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #readout: HTMLPreElement;
  #elapsedS = REFRESH_S;
  #encounterId: string | null = null;
  #triggerShipId: string | null = null;
  #responderId: string | null = null;

  constructor(container: HTMLElement, host: EncounterDebugHost, onFocusBack: () => void) {
    const panel = document.createElement('aside');
    panel.className = 'hud-plate';
    panel.dataset['testid'] = 'encounter-debug-panel';
    panel.dataset['interactive'] = '';
    panel.style.cssText =
      'position:fixed;top:4.5rem;left:0.75rem;z-index:45;width:24rem;max-height:calc(100vh - 10rem);overflow-y:auto;padding:0.55rem 0.75rem;display:grid;gap:0.4rem;font:500 0.7rem/1.35 ui-monospace,Consolas,monospace;color:#d8e2dc;pointer-events:auto;';

    const title = document.createElement('div');
    title.className = 'engraved';
    title.textContent = 'DEV · Encounter';
    panel.append(title);

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:0.3rem;';
    let target = row;
    const button = (label: string, testId: string, onClick: () => void): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mech';
      btn.style.fontSize = '0.64rem';
      btn.textContent = label;
      btn.dataset['testid'] = testId;
      this.#bag.listen(btn, 'click', () => {
        onClick();
        onFocusBack();
      });
      target.append(btn);
    };
    button('Trigger encounter', 'encounter-trigger', () => {
      if (this.#encounterId) {
        host.issue({ type: 'triggerEncounter', encounterId: this.#encounterId });
      }
    });
    button('Sink trigger ship', 'encounter-sink-trigger', () => {
      if (this.#triggerShipId) {
        host.issue({ type: 'debugSetVessel', shipId: this.#triggerShipId, integrity: 0 });
      }
    });
    button('Restart scenario', 'encounter-restart', () => host.restart());
    button('Free roam (C)', 'encounter-free-roam', () => host.toggleFreeRoam());
    panel.append(row);

    const gunRow = document.createElement('div');
    gunRow.style.cssText = row.style.cssText;
    gunRow.dataset['testid'] = 'artillery-debug-controls';
    target = gunRow;
    const gun = (
      label: string,
      testId: string,
      action: ArtilleryDebugCommand['action'],
      extra: Partial<ArtilleryDebugCommand> = {},
    ): void =>
      button(label, testId, () => {
        if (this.#responderId) {
          host.issue({ type: 'debugArtillery', shipId: this.#responderId, action, ...extra });
        }
      });
    gun('Guns: engage', 'artillery-engage', 'engage');
    gun('Guns: hold', 'artillery-hold', 'hold');
    gun('Guns: auto', 'artillery-auto', 'auto');
    gun('Test shot', 'artillery-fire', 'fire');
    gun('Hit test', 'artillery-fire-exact', 'fire', { exact: true });
    gun('Knock out A', 'artillery-disable-a', 'disableMount', { mountId: 'A' });
    gun('Repair guns', 'artillery-repair', 'repairMount');
    panel.append(gunRow);

    this.#readout = document.createElement('pre');
    this.#readout.dataset['testid'] = 'encounter-debug-readout';
    this.#readout.style.cssText = 'margin:0;white-space:pre;';
    panel.append(this.#readout);

    container.append(panel);
    this.element = panel;
    this.#bag.add(() => panel.remove());
  }

  /** Refreshes the readout at ~10 Hz; writes the DOM only when the text changed. */
  update(snapshot: SimulationSnapshot, frameDtS: number): void {
    this.#elapsedS += frameDtS;
    if (this.#elapsedS < REFRESH_S) return;
    this.#elapsedS = 0;
    const enc = snapshot.encounters?.[0];
    this.#encounterId = enc?.id ?? null;
    this.#triggerShipId = enc?.definition.trigger.shipIds[0] ?? null;
    this.#responderId = enc?.responders[0]?.shipId ?? null;
    setText(this.#readout, enc ? describe(snapshot, enc) : 'No encounter in this scenario.');
  }

  dispose(): void {
    this.#bag.dispose();
  }
}

function describe(snapshot: SimulationSnapshot, enc: EncounterState): string {
  const lines: string[] = [
    `t=${snapshot.timeS.toFixed(1)}s  perception=${snapshot.perception?.enabled ? 'ON' : 'off'}`,
    `Encounter ${enc.id}: ${enc.phase}`,
    `  trigger   ${enc.definition.trigger.kind} [${enc.definition.trigger.shipIds.join(', ')}]`,
    `  source    ${enc.source ?? '—'}  event #${enc.triggerEventId ?? '—'}  ignored ${enc.ignoredTriggers}`,
    `  activated ${fmtTime(enc.activatedAtS)}  dispatch ${fmtTime(enc.dispatchAtS)}`,
    `  incident  ${fmtPos(enc.incidentM)}  reported ${fmtPos(enc.reportedDatumM)}`,
  ];
  for (const r of enc.responders) {
    lines.push(`  responder ${r.shipId}: ${r.status} @ ${fmtTime(r.resolvedAtS)}`);
  }

  const events = snapshot.gameplayEvents ?? [];
  lines.push('', `Gameplay events (${events.length}):`);
  for (const ev of events.slice(-MAX_EVENTS)) {
    lines.push(`  #${ev.id} ${fmtTime(ev.timeS)} ${ev.kind} ${ev.shipId} ${fmtPos(ev.positionM)}`);
  }

  const responderId = enc.responders[0]?.shipId;
  const ship = snapshot.ships.find((s) => s.id === responderId);
  lines.push('', ...describeResponder(ship, enc.reportedDatumM, responderId));
  const battery = snapshot.artillery?.find((b) => b.shipId === responderId);
  lines.push('', ...describeArtillery(snapshot, battery));
  return lines.join('\n');
}

function describeResponder(
  ship: NavalShipState | undefined,
  datum: Vec2 | null,
  id: string | undefined,
): string[] {
  if (!ship) return [`${id ?? 'responder'}: not present (sunk/removed)`];
  const ai = ship.ai;
  const range = datum
    ? `${Math.hypot(datum.x - ship.positionM.x, datum.z - ship.positionM.z).toFixed(0)} m`
    : '—';
  const out = [
    `${ship.name} [${ship.damageState}, integrity ${((ship.integrity ?? 1) * 100).toFixed(0)}%]`,
    `  state ${ai?.state ?? '—'} (${(ai?.stateTimeS ?? 0).toFixed(1)}s)  ${mpsToKnots(ship.speedMps).toFixed(1)} kn  hdg ${ship.headingDeg.toFixed(0)}°`,
    `  pos ${fmtPos(ship.positionM)}  range to datum ${range}`,
    `  knowledge conf ${(ai?.knowledge.confidence ?? 0).toFixed(2)}  last ${ai?.knowledge.lastIntelKind ?? '—'}  datum ${fmtPos(ai?.knowledge.datumPositionM)}`,
    `  awareness ${ship.perception ? `${ship.perception.level} ${ship.perception.awareness.toFixed(2)}` : '—'}  target ${ship.targeting?.selectedTarget ? `${ship.targeting.selectedTarget.entityId} (${ship.targeting.recommendedWeapon})` : `none (${ship.targeting?.invalidReason ?? 'noContacts'})`}`,
    `  notFiring gun=${ship.targeting?.gunBlockReason ?? '—'}  dc=${ship.targeting?.depthChargeBlockReason ?? '—'}`,
  ];
  const history = ai?.transitionHistory ?? [];
  out.push(`  transitions (${history.length}):`);
  for (const tr of history.slice(-MAX_HISTORY)) {
    out.push(
      `    ${fmtTime(tr.timeS)} ${tr.from} → ${tr.to} (${tr.reason}${tr.triggerKind ? `/${tr.triggerKind}` : ''})`,
    );
  }
  return out;
}

function describeArtillery(
  snapshot: SimulationSnapshot,
  battery: ShipArtilleryState | undefined,
): string[] {
  if (!battery) return ['Artillery: none'];
  const shells = snapshot.shells ?? [];
  const out = [
    `Artillery [${battery.control}] engaged=${battery.engaged ? 'yes' : 'no'} since ${fmtTime(battery.engagedSinceS)}  salvo ${battery.salvo}`,
    `  laid on ${fmtPos(battery.targetM)}  shells in flight ${shells.length}  hull ${((snapshot.submarine.pressure?.hullIntegrity ?? 1) * 100).toFixed(0)}%`,
  ];
  for (const m of battery.mounts) {
    out.push(
      `  ${m.id} ${m.status.padEnd(9)} train ${m.trainOffsetDeg.toFixed(1).padStart(6)}°  elev ${m.elevationDeg.toFixed(1).padStart(4)}°  reload ${m.cooldownS.toFixed(1)}s  shots ${m.shotsFired}`,
    );
  }
  const events = snapshot.artilleryEvents ?? [];
  for (const ev of events.slice(-MAX_EVENTS)) {
    out.push(`  #${ev.id} ${fmtTime(ev.timeS)} ${ev.kind} ${ev.mountId} ${fmtPos(ev.positionM)}`);
  }
  return out;
}
