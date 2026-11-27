# Project state

**Cut:** 2026-11-27. The code is the source of truth. Behaviour: [GAME_SYSTEMS](GAME_SYSTEMS.md);
contracts: [ARCHITECTURE](ARCHITECTURE.md); reasons: [DECISIONS](DECISIONS.md).

## Milestones

| Milestone            | Status                                | Detail                          |
| -------------------- | ------------------------------------- | ------------------------------- |
| M0 Foundation        | Done                                  | [roadmap](ROADMAP.md#m0)        |
| M1 Basic navigation  | Implemented, **pending owner review** | [M1 evidence](milestones/M1.md) |
| M2 Ocean & periscope | Next — **not authorized**             | [roadmap](ROADMAP.md#m2)        |
| M3–M6                | Not started                           | [roadmap](ROADMAP.md)           |

## Working

- Naval testing sandbox (North Atlantic): procedural Type VIIC submarine (U 96, 4th patrol) with 4
  LODs, animated fittings (propellers, rudders, hydroplanes, periscopes, outer bow torpedo doors),
  PBR materials and off-main-thread Web Worker texture generation ([TYPE_VIIC_REFERENCE](TYPE_VIIC_REFERENCE.md)).
- Static procedural WWII merchant cargo ship (`SS Northwood`) with wave buoyancy, simplified
  oriented-box collision hull, impact scars, progressive battle-damage list/sinkage and smoke.
- Visual arcade test torpedo system: manual outer bow torpedo door (`G`, `CLOSED`/`OPENING`/`OPEN`/`CLOSING`),
  test torpedo launch (`T`, requires open door), underwater bubble trail, surface track and impact VFX.
- Displaced ocean shader sharing the wave spectrum with vessel buoyancy (heave, pitch, roll),
  dynamic bow foam collar, curved stern wake and clear-coat hull wetness.
- Four lighting presets (`day`, `overcast`, `sunset`, `night`) with procedural PBR IBL cubemap
  and dusk/night vessel navigation lights; three graphics quality profiles (`low`, `medium`, `high`)
  switchable live in the pause menu or via `?quality=` / `?lighting=`.
- Gradual helm: ordered/actual heading, speed and depth; surfaced/submerged state.
  See [navigation](GAME_SYSTEMS.md#navigation).
- External camera (`V` orbit / chase) plus independent 3D Free Roam observation camera (`C`,
  `WASD`, `Q/E`, `Shift`/`Ctrl`, pointer-lock mouse look, wheel speed, above/below water),
  keyboard and touch helm, contextual HUD, pause menu, restart.
- Dev perf overlay (`?debug`), production PWA build with offline precache and prompt-to-update.

## Limitations and open items

- Type VIIC hull lines and fitting coordinates are proportioned from photos rather than a lines
  plan; visual inspection and screenshot comparison still need the owner's browser review.
- Audio playback and settings are planned for M4. See the [draft audio library](ASSETS.md#draft-audio-library).
- No periscope station, contacts, detection or combat (later milestones).
- PWA installability not verified (needs a real HTTPS deployment).
- Real-device performance not measured in a visible browser yet; see [PERFORMANCE](PERFORMANCE.md).
- Not a Git repository yet (owner decision pending).
- Lint is oxlint, not ESLint, until `typescript-eslint` supports TS 7.
