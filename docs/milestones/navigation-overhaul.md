# Navigation overhaul: acceptance

Status: phases 1–6 implemented 2026-12-03, pending owner review. Brief §21 criteria with their
evidence; re-run with `npm run check` and `npm run build`. Browser items need a visible window
(the in-app pane delivers no animation frames).

| §21 criterion                                    | Evidence                                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Mass and inertia; progressive acceleration/brake | `navigation.test.ts` (regime then inertia, coasting, reversal); figures below                            |
| Top speeds coherent with the Type VIIC           | `navigation.test.ts` pins 17.7 kn surfaced, 7.6 kn submerged ([reference](../TYPE_VIIC_REFERENCE.md))    |
| Propellers answer the engine orders              | `propellerMotion.test.ts` (shaft rpm only, spin sense, anti-strobe at 30/60/120)                         |
| Rudders and planes animated                      | `rudderSweep.test.ts` (sweep clearance), `diving.test.ts` (plane actuators)                              |
| Curved course changes; no pivot at rest          | `navigation.test.ts` (braking curve, turning circle, no pivot), `route.test.ts`                          |
| Smooth diving and surfacing                      | `diving.test.ts` (phases, no jumps), `seaMotion.test.ts` (no snap through the surface)                   |
| Submerged clearly different from surfaced        | Electric drive and top speed, half the yaw rate, sea motion damped then gone (`navigation`, `seaMotion`) |
| Wakes follow the real displacement               | `wake.test.ts`, `diveVisuals.test.ts` (way, screw wash, air sources)                                     |
| Instruments show the simulation                  | `navalUi` unit and integration tests (rudder strip, helm row, route, reports)                            |
| Same behaviour at 30, 60 and 120 FPS             | `navigationAcceptance.test.ts` (whole session), `gameLoop.test.ts`, per-system dt tests                  |
| Physics independent of graphics quality (§18)    | `navigationAcceptance.test.ts` (low vs high: identical state)                                            |
| No regressions (cameras, collisions, combat)     | Full suite (`npm run check`)                                                                             |
| Performance fit for a PWA                        | [Performance](../PERFORMANCE.md) measurements; real FPS still unmeasured                                 |

## Measured handling (default config, 2026-12-03)

Surfaced 0 → 90 % flank 115 s. All stop from flank: half speed in 54 s, below 1 kn after ~300 s
and ~770 m. Back emergency from flank: stopped in 167 s, 538 m (astern runs on the motors).
Alarm dive at full ahead: deck under in 15 s, 30 m in 44 s (normal dive 39 s / 71 s). Surfacing
from 30 m: 76 s. Full rudder at ahead standard: steady circle ≈ 243 m surfaced (9.2 → 8.2 kn),
≈ 248 m at 40 m (4.9 → 4.4 kn); `turningDiameter*` (320 / 360 m) is the circle from way alone,
screw wash tightens it. 90° course change at standard to a steady course: 76 s. All provisional;
the 320/360 m circles and the diesel rpm are estimates without a historical source.

## Owner checks (visible browser)

Feel of acceleration, turning and diving; propellers, rudders and planes under the free camera;
wakes, spray and engine audio; the HUD instruments; FPS with `?debug` on PC and a phone;
`?debug=vectors` (velocity green, thrust orange, wave sampling points cyan).
