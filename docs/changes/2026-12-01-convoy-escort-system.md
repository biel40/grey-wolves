# Modular convoy and escort system (Phase 4)

- What: Added a data-driven naval group layer for configurable merchant-and-escort convoys with formation station-keeping, pairwise CPA collision avoidance, persistent vessel damage pacing, abstract non-omniscient group alert sharing, post-sinking wreck removal (`SimulationSnapshot.wrecks`), group dissolution, and a dev-only 3-merchant + 2-destroyer sandbox (`?convoy`).
- Why: Phase 4 request to support configurable convoys and escorts while preserving per-vessel lifecycles, rendering views and AI controllers.
- Where: `src/simulation/navalGroups.ts`, `src/simulation/formationSteering.ts`, `src/simulation/config.ts`, `src/simulation/types.ts`, `src/simulation/ships.ts`, `src/simulation/simulation.ts`, `src/gameplay/convoySandboxScenario.ts`, `src/gameplay/trainingScenario.ts`, `src/app/gameSession.ts`, `src/ui/destroyerSandboxPanel.ts`, `src/ui/stationPanels.ts`, `src/main.ts`, `tests/unit/navalGroups.test.ts`, `tests/integration/convoyLifecycle.test.ts`.
- Verified: `npm run check` and `npm run build` (plus focused unit and NullEngine integration tests); visual look of `?convoy` at 60 FPS remains for owner's browser review.
- Learned: Group alert broadcasts must require strictly newer `lastIntelTimeS > lastBroadcastS` (and event timestamps) so relayed `groupAlert` intel cannot re-trigger infinite alert ping-pong between escorts.
