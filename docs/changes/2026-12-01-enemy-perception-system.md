# Abstract, game-balanced enemy perception system (Phase 3)

- What: Implemented an abstract enemy perception model (`vesselPerception.ts`) using fictional,
  game-balanced visual & acoustic cues, four hysteresis-guarded awareness levels (`UNAWARE`,
  `SUSPICIOUS`, `ALERTED`, `TRACKING`), bounded uncertain contact datums that freeze & expand on
  signal loss, gradual awareness buildup/decay, and three difficulty presets (`forgiving`,
  `standard`, `intense`) synced with lighting visibility. Perception feeds the existing enemy FSM
  strictly through `VesselIntelEvent`s. Added deterministic perception test scenarios
  (`perceptionScenarios.ts`) and dev-only 3D perception debug rings (`perceptionDebugViz.ts`) +
  difficulty/scenario controls in `?destroyer`.
- Why: Create readable stealth tension while preserving fairness, player evasion agency and zero
  omniscient NPC behavior.
- Where: `src/simulation/vesselPerception.ts`, `types.ts`, `navigation.ts`, `ships.ts`,
  `simulation.ts`; `src/gameplay/perceptionScenarios.ts`, `destroyerSandboxScenario.ts`,
  `trainingScenario.ts`; `src/rendering/ships/perceptionDebugViz.ts`; `src/app/gameSession.ts`;
  `src/ui/destroyerSandboxPanel.ts`; `tests/unit/vesselPerception.test.ts`,
  `tests/integration/destroyerLifecycle.test.ts`.
- Verified: `npm run check` and `npm run build` pass; dev 3D perception viz and sandbox controls
  are stripped from production bundles.
