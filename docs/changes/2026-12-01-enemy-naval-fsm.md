# Modular deterministic enemy naval FSM (Phase 2)

- What: Extended the enemy naval AI with a configurable, deterministic finite state machine
  (`IDLE`, `PATROL`, `ALERT`, `ENCOUNTER`, `SEARCH`, `RETURN_TO_PATROL`, `DISABLED`, `SINKING`,
  `DESTROYED`), minimum dwell hysteresis, transition cooldowns, explicit state-exit/state-entry
  events, bounded transition history, and a non-omniscient `VesselIntelEvent` gameplay interface
  (`injectVesselEvent`). Extended the dev-only `?destroyer` sandbox with live FSM state inspection,
  transition history, and synthetic event injection. No combat implemented.
- Why: Keep tactical decision-making decoupled from navigation, rendering and physics while
  guaranteeing enemy vessels never read player state directly.
- Where: `src/simulation/vesselEvents.ts`, `vesselFsm.ts`, `vesselAi.ts`, `vesselClasses.ts`,
  `ships.ts`, `types.ts`, `navigation.ts`, `torpedoes.ts`, `simulation.ts`;
  `src/ui/destroyerSandboxPanel.ts`; `tests/unit/vesselFsm.test.ts`,
  `tests/integration/destroyerLifecycle.test.ts`.
- Verified: `npm run check` (typecheck, lint, format check, full Vitest suite) and `npm run build`
  pass; dev sandbox excluded from production bundle.
