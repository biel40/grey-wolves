# Navigation overhaul phase 1: propulsion and steering physics

- What: engine orders (SH III naming: back emergency … ahead flank) set shaft regimes; shafts
  spin up/down and rest before reversing; thrust vs. hull resistance moves the boat's mass
  (surge), rudders drive a Nomoto yaw model with sway drift and turning drag. Course steering
  uses a braking curve; direct rudder (`,` `.` `Z`) added. No pivoting at rest.
- Why: owner's navigation overhaul brief (SH III + Type VIIC reference), phase 1 of 6.
- Where: `src/simulation/propulsion.ts`, `steering.ts`, `typeVIIC.ts` (documented data,
  uboat.net), `navigation.ts`, `config.ts` (`DEFAULT_PROPULSION_CONFIG`,
  `DEFAULT_STEERING_CONFIG`); `setEngineOrder`/`setRudder` commands; helm, telegraph, crew reports
  and drive status read the simulated order/shafts.
- Verified: `npm run check` (65 files, 537 tests) and `npm run build` pass; new tests cover top
  speeds, inertia, coasting, reversal, drive change on diving, no-pivot, overshoot, turn radius,
  astern steering and 30/60/120 Hz step consistency. Browser: telegraph labels and an order seen.
- Learned: diesel rpm (470) is an estimate (the source gives none); electric max rpm is derived
  from power. Evading by stopping now takes ~2 min (the boat coasts); old tests assuming instant
  acceleration were given longer windows. Rudder/propeller rendering still uses the old cues
  (phase 2). Owner to judge the feel in a visible browser.
