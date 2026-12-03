# Naval AI, detection, target acquisition and depth charges

- What: Implemented an autonomous, non-omniscient Naval AI pipeline for enemy destroyers:
  `NavalDetectionSystem` (visual profile/LOS/weather/fog, logical smoke/explosion/damaged-vessel
  stimuli decoupled from particles and graphics quality, acoustic and active ASDIC sonar, staggered
  5 Hz evaluation), independent per-vessel Contact Registry (`clue`/`suspicious`/`identified`/
  `hostile`/`lost`), decoupled `TargetingSystem` with faction hostility checks and explicit
  invalid/not-firing diagnostics, six-state FSM (`PATROL`, `SUSPICIOUS`, `INVESTIGATING`,
  `ENGAGING`, `SEARCHING`, `RETURNING_TO_PATROL`), integration with existing 4.7-inch artillery
  (surface-only fire gate, wider dispersion on estimated fixes) plus stern depth-charge runs for
  submerged contacts, autonomous perception enabled in `TRAINING_SCENARIO`, and a dev-only
  `?aidebug` Naval AI inspector.
- Why: Owner request to fix sandbox destroyers not detecting or engaging the player autonomously
  and establish a reusable WWII naval AI foundation.
- Where: `src/simulation/navalAiConfig.ts`, `navalStimuli.ts`, `navalContacts.ts`,
  `targetingSystem.ts`, `navalDetection.ts`, `depthCharges.ts` (new); `vesselEvents.ts`,
  `vesselFsm.ts`, `vesselAi.ts`, `vesselPerception.ts`, `navalArtillery.ts`, `vesselClasses.ts`,
  `pressure.ts`, `simulation.ts`, `types.ts`, `ships.ts`, `encounters.ts`, `navalGroups.ts`,
  `gameplay/trainingScenario.ts`; `src/rendering/gameRenderer.ts`, `perceptionDebugViz.ts`;
  `src/ui/navalAiDebug.ts`, `navalAiDebugPanel.ts` (new), `reports.ts`, `es/en/ca` locales;
  `docs/NAVAL_AI.md` (new).
- Verified: see the closing report of this change (`npm run check`, `npm run build`, new
  `tests/unit/navalAiSystem.test.ts` and `tests/integration/navalAiSandbox.test.ts`). Visual feel,
  engagement pacing and depth-charge VFX/audio remain for owner review in a visible browser
  (`?aidebug`).
- Learned: `encounterStandoffM` must stay comfortably above artillery `minRangeM` (420 m vs 150 m)
  so closing destroyers do not park inside their own gun dead-zone; multi-channel sensor gains need
  sub-additive fusion (`max + 0.18 * secondary`) to avoid instant detections.
