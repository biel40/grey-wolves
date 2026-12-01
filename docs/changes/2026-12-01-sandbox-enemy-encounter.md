# Sandbox enemy encounter foundation

- What: The naval sandbox now has HMS Griffin (G-class) patrolling ~2.6 km away from the start.
  Sinking the merchant raises one `shipFoundering` gameplay event that activates a one-shot
  encounter; after a simulated delay the destroyer gets an imprecise `distressReport`, runs in under
  `ALERT`, searches the datum and returns to patrol. Dev inspector `?encounter` (trigger, sink
  trigger ship, restart, event log, responder state, transition history). No guns or depth charges.
- Why: Owner request for the first hostile naval encounter, built on existing systems.
- Where: `src/simulation/gameplayEvents.ts`, `encounters.ts` (new); `simulation.ts`, `types.ts`
  (`triggerEncounter`, `gameplayEvents`, `encounters`), `config.ts` (`DEFAULT_ENCOUNTER_TUNING`),
  `vesselEvents.ts` (`distressReport`), `vesselFsm.ts` (`alertTransitMaxS`,
  `alertArrivalRadiusM`, default off), `vesselAi.ts`/`ships.ts` (per-vessel `fsmOverrides`);
  `src/gameplay/sandboxEncounter.ts` (new), `trainingScenario.ts`; `src/ui/encounterDebugPanel.ts`
  (new), `gameSession.ts`, `gameApp.ts`, `main.ts`; summary text in es/en/ca.
- Verified: `tests/unit/encounters.test.ts` (13 tests). Because another session's uncommitted
  ocean/underwater rendering work was in the same folder and broke rendering tests and boot, the
  change was checked alone in a clean worktree at `HEAD`: typecheck, `npm run build` and the
  full suite (54 files, 465 tests) pass; lint has no errors. Browser: panel and initial destroyer
  state only (hidden pane, no frames). Owner to watch the run-in and distance visibility.
- Learned: `detectShipFounderingEvents` compares `previous.ships` with the final ships of the
  tick, so debug patches and torpedo hits both raise it; a respawned hull (new `spawnGeneration`)
  is a new ship. Encounters ignore later triggers (`ignoredTriggers` counts them).
