# Architecture

Strict TypeScript 7, Babylon.js 9, Vite 8 (Rolldown), Vitest 5. No UI framework, no physics engine,
no server. Reasons for each choice: [DECISIONS](DECISIONS.md).

## Flow

```text
main.ts -> RenderEngine (one WebGL context) + GameApp (input devices, restarts) + PWA registration
        -> GameSession (one scenario run)
           -> GameLoop (fixed 1/30 s tick) -> Simulation.step(dt, commands) -> snapshot
           -> GameRenderer (interpolates previous/current snapshot) -> scene.render
           -> Hud / PauseMenu / DebugOverlay (read snapshots)
           <- HelmController <- semantic actions <- KeyboardInput / TouchHelm
```

## Responsibilities

| Path              | Owns                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| `src/main.ts`     | Composition root: engine, app, HMR teardown, fatal errors, PWA registration (production only).              |
| `src/app/`        | `GameApp` (app lifetime, restarts), `GameSession` (one run: sim + renderer + HUD + menus + loop).           |
| `src/core/`       | Framework-free infrastructure: `GameLoop`, semantic input (`input/`), `DisposableBag`, `visualSettings.ts`. |
| `src/simulation/` | Pure state, navigation, commands and config. No Babylon, DOM or audio.                                      |
| `src/rendering/`  | Everything Babylon: engine, scene, displaced ocean, wake, lighting/IBL, Type VIIC (`uboat/`), camera rig.   |
| `src/gameplay/`   | Scenarios (M1: training). Missions and AI arrive later.                                                     |
| `src/i18n/`       | Player-facing text: `t()`, Spanish source catalog and English/Catalan translations ([I18N](I18N.md)).       |
| `src/ui/`         | Naval HUD (`hud.ts`), instruments, stations, crew reports, comms log, menus, helm, touch, formatting.       |
| `tests/`          | `unit/`, `integration/` (real Babylon on `NullEngine` + happy-dom), `helpers/` (fake rAF, leaks).           |
| `src/audio/`      | Gesture-unlocked Web Audio mixer, bundled MP3s and local audio preferences.                                 |

`src/app/` is a deviation from the brief's tree: it makes composition importable and testable,
because `main.ts` has side effects.

## Boundaries

- Simulation never imports Babylon, DOM or audio; it imports only sibling simulation modules.
- Rendering reads snapshots and translates coordinates; it never writes simulation state.
- UI emits `Command`s and consumes state. Input produces semantic actions (`src/core/input/actions.ts`).
- Only `src/rendering/**` and `src/app/**` import `@babylonjs/*`.
- Enforced by oxlint `no-restricted-imports` + `import/no-cycle`, `tsconfig.simulation.json`
  (`lib: ES2023`, no ambient types) and `tests/unit/architecture.test.ts`.

## Contracts

```ts
SubmarineState { positionM {x,z}, headingDeg, speedMps, depthM /* keel */,
                 targetHeadingDeg, targetSpeedMps, targetDepthM,
                 periscopeRaised, periscopeExtension, torpedo…,
                 dive { phase, phaseTimeS, emergency, verticalSpeedMps, ballast,
                        pitchDeg, rollDeg (+ rates), planeAngle (order),
                        bowPlaneAngle, sternPlaneAngle (actual) },
                 propulsion { engineOrder, orderedSpeedMps, mode, targetRpm, rpm, thrustN, … },
                 steering { mode, rudderOrderDeg, rudderAngleDeg, yawRateDegPerS, swayMps },
                 route { waypoints, activeIndex, engaged } /* orders courses only */
                 convoyAutopilot { status, targetContactId, destinationM, orderedHeadingDeg, remainingDistanceM, etaS, … }
                 blastDynamics? { phase, surge/sway/heaveVel, roll/pitch/yaw, suppression } }
Command = setHeading | setRudder | setSpeed | setEngineOrder | setDepth{emergency?}
        | setRoute{waypoints, activeIndex?} | followRoute{following}
        | reportConvoyContact | engageConvoyAutopilot | cancelConvoyAutopilot | … | pause
Simulation.step(dtSeconds, commands) -> SimulationSnapshot  // { tick, timeS, paused, submarine, diveState, convoyContacts, … }
```

- SI units internally (m, s, m/s). Knots exist only in `src/ui`.
- Depth is positive downward; visual Y is up (`worldY = -depth`). Submarine depth is keel depth;
  the boat mesh sits at `-depth - KEEL_Y` (model origin = design waterline).
- `dive` is the single authoritative vertical state: rendering (attitude, planes, effects),
  cameras, HUD and audio read it; none of them animate depth or trim on their own.
- `propulsion` and `steering` are likewise authoritative for shafts, rudders and yaw: orders set
  regimes, `stepSubmarine` integrates them; `targetSpeedMps` is the speed the order settles at.
  The renderer animates screws from `propulsion.rpm`, rudders from `rudderAngleDeg` and planes
  from the actual plane angles (interpolated in `InterpolatedPose`), never from speed or orders.
- Heading 0° → +Z, 90° → +X (clockwise), normalized to [0, 360). Babylon is left-handed:
  `rotation.y = headingRad`.
- Commands apply in order at the start of a step; non-finite values are ignored; values are clamped.
- Snapshots are immutable and new per tick. The render path reuses pose/vector objects.
- Same commands + ticks → same state (AC-04), regardless of frame timing.
- Ships with a class `structure` layout carry `NavalShipState.structure` (sections, joints,
  components; `src/simulation/structuralDamage.ts`), projected onto integrity, damage state, list,
  trim and navigation limits by `shipStructure.ts`. Fixed ticks publish `hullMotion` with the
  connected or fractured hull poses. Naval projectile sweeps use those poses and the views
  interpolate them ([naval damage](NAVAL_DAMAGE.md)).
- Naval presentation reads gameplay damage only: `NavalShipState.damageState`/list/sinkage →
  `SinkingController` (pure, `src/rendering/naval/`) → pose and emitter intensities →
  `NavalEffects` (pooled particles, instanced water columns, ocean foam table, flash light).
  Impacts reach it through `NavalFleetRenderer.notifyImpact`; nothing is written back.
- Gameplay owns when a ship sinks. A structured hull counts as lost once all bodies submerge and
  starts wreck retention after they settle on the seabed. Other ships become `sunk` after
  `founderS` and start `wreckRetentionS` then. `removeExpiredWrecks` moves expired hulls to
  `SimulationSnapshot.wrecks`, and `tallySinkings` aggregates both for HUD and Game Over.
- Naval groups (`navalGroups.ts`, `formationSteering.ts`) coordinate shared routes, moving
  formation slots, [collision avoidance](COLLISIONS.md#avoidance) and abstract non-omniscient group alerts
  without overriding individual vessels' lifecycles, visual views or AI FSMs.
- `SubmarineState.flak` and `deckGun` have independent mount state and orders. They share the
  ballistic pool, wave pose, events and camera. [Flak](NAVAL_ARTILLERY.md#flak) hold input
  issues a fire request per simulation tick. Only the mount determines when a round leaves.
- Hull contacts (`navalCollisions.ts`) are resolved after all vessels move and before weapons, for
  every pair and in 3D. Results reach the snapshot as `collisionEvents`, `collisionContacts` and
  `collisionWarning`; a push on a ship is `contactMotion`. See [collisions](COLLISIONS.md).
- Torpedoes and their `ImpactEvent`s carry the `ownerId` of the boat that fired them, so scoring
  never assumes that every hit belongs to the player.
- Gameplay domain events (`gameplayEvents.ts`) are derived inside `Simulation.step` by comparing
  the previous and next ships, so each change fires once (`shipFoundering` on entering
  `heavilyDamaged`/`sunk`); a bounded log lives in `SimulationSnapshot.gameplayEvents`.
  Encounters (`encounters.ts`) consume them: `DORMANT → TRIGGERED → ACTIVE`, activated once, then
  after `responseDelayS` of simulated time each responder gets an abstract `distressReport` intel
  event (imprecise incident datum, never the submarine) until its FSM takes it up. Producer
  (sinking) and responder (destroyer) never reference each other.
- Naval AI, perception, targeting and depth charges (`navalAiConfig.ts`, `navalStimuli.ts`,
  `navalDetection.ts`, `navalContacts.ts`, `targetingSystem.ts`, `depthCharges.ts`): world smoke
  and explosion stimuli run in `Simulation.step`, staggered perception updates each ship's Contact
  Registry (`NavalShipState.contacts`) and `TargetingSystem` (`NavalShipState.targeting`), feeding
  the 6-state FSM, surface-only 4.7-inch artillery (`navalArtillery.ts`) and stern depth charges
  (`depthChargeRacks`, `depthCharges`, `depthChargeEvents`). Rendering feeds depth-charge
  detonations into `NavalEffects.spawnExplosion`. See [naval AI](NAVAL_AI.md).
- Naval artillery (`navalArtillery.ts`, `artilleryMount.ts`, `artilleryProjectiles.ts`,
  `artilleryImpacts.ts`, shared `waves.ts`) runs in `Simulation.step` after torpedoes: enemy
  batteries (`artillery`), arcade `shells`, ballistic `ballisticShells`, submarine `deckGun` mount
  FSM (`SubmarineState.deckGun`, coupled to `SubmarineState.seaMotion`), localized ship damage
  (`NavalShipState.artilleryDamage`) and `artilleryEvents`. Rendering reads them (`Uboat.applyDeckGun`,
  `DeckGunCamera`, `NavalFleetRenderer.notifyShellImpact`, `ArtilleryEffects`); audio layers live in
  `src/audio/artilleryAudio.ts`.
- Naval sound cues leave rendering as plain world-space events (`drainNavalSounds`, ambience
  levels); `GameSession` forwards them with the camera pose to `GameAudio` (no layer imports).
- Scenarios opt into `AirMission`. The fixed tick runs `stepAviation` after world stimuli, prior to
  ship AI and weapons. Only estimated fixes reach the escort FSM and chart. Released weapons enter
  `stepDepthCharges` with the aircraft velocity. `SimulationSnapshot.aviation` carries flight poses,
  observations and transient events. Session notices are consumed on ticks, poses on frames.
- Scenarios opt into a pack of allied boats (`wolfpack`). `Simulation` steps it after the player's boat
  and passes its hulls as `allies` to stimuli, aviation, detection, collisions, artillery and depth
  charges. Harm to any boat lands through `applyBoatHarm`. See [allied boats](WOLFPACK_AI.md).
- Particles and water columns draw in rendering group 1 with the depth of group 0 kept, so they
  sit on top of the alpha-blended ocean yet stay occluded by hulls and the sea surface.

## Lifecycle

- One Babylon `Engine` for the app lifetime (`RenderEngine`), driven manually
  (`beginFrame` / `scene.render` / `endFrame`); `runRenderLoop` is never used.
- `GameLoop`: fixed tick 1/30 s, frame time clamped to 0.25 s, at most 8 ticks per frame, at most
  one pending animation frame; `start()` is idempotent, `stop()` cancels. Rendering interpolates
  with `alpha`. Hidden tab → pause; `resetClock()` avoids a time jump on return.
- Every listener goes through `DisposableBag.listen()` (AbortSignal) or is removed explicitly.
- Restart = `GameSession.dispose()` + new `GameSession`. The integration test proves no loops,
  scenes, DOM nodes or listeners accumulate (AC-05).
- With `mainMenu`, `GameApp` starts on the title screen (`MainMenu` + `MenuMusic`) and has
  no session until a patrol begins; returning to the menu disposes the session the same way.
- `GameApp` keeps one audio context and the volume preferences. `GameSession` selects sounds from
  simulation snapshots and, each frame, the soundtrack mood (`MusicDirector`, pure) that
  `PatrolMusic` (owned by `GameApp`, streaming) plays; the session stops it on dispose. The mixer releases session voices on restart and reuses the submarine
  recordings decoded for that audio context.
- In dev, `import.meta.hot.dispose` tears the whole app down before a hot update.

## Conventions

- `erasableSyntaxOnly`: no enums, namespaces or constructor parameter properties.
  `verbatimModuleSyntax`: `import type` for types. Imports use explicit `.ts` extensions.
- Babylon: deep ES imports (`@babylonjs/core/Meshes/Builders/groundBuilder`), never the barrel.
  It is split into its own long-cached `babylon` chunk (`build.rolldownOptions.output.codeSplitting`).
- Tests read raw sources with `import.meta.glob(..., { query: '?raw' })`, not `node:fs`
  (no `@types/node` in this browser-typed project).
- Integration tests use `NullEngine` with `attachCameraControls: false`.

## Extension points

- **New command:** add the variant to `Command` in `src/simulation/types.ts`, apply it in
  `simulation.ts`, map an action in `HelmController`, test in `unit/simulation`.
- **New input action:** `HELM_ACTIONS`/`SYSTEM_ACTIONS` in `src/core/input/actions.ts`, default key in
  `keyBindings.ts`, label in `src/app/controls.ts`, and a button in `src/ui/touchHelm.ts` if touch needs it.
- **New scenario:** a `Scenario` data object (see `src/gameplay/trainingScenario.ts`) passed to
  `GameApp` via its `scenario` option; `GameSession` runs it.
- **New mission:** a config block plus an entry in `MISSIONS` (`src/gameplay/missions.ts`), its texts
  and a thumbnail. See [missions](MISSIONS.md#contract).
- **New tunable:** add it to the relevant config object with a doc comment and units; never inline it.
- **New naval vessel class:** add the `ShipClass` id to `src/simulation/types.ts`, register its hull,
  manoeuvring, damage and `VesselFsmConfig` in `VESSEL_CLASS_REGISTRY` (`vesselClasses.ts`), add its
  [collision profile](COLLISIONS.md#new-class), map
  its presentation profile in `shipProfiles.ts`, implement `NavalEntityView` (reusing
  `SinkingController`, `NavalEffects`, `SurfaceWake`) and wire it in `NavalFleetRenderer`. Enemy AI
  decisions (`vesselFsm.ts`, `vesselAi.ts`) never read player state directly; abstract perception
  (`vesselPerception.ts`) or dev injectors deliver uncertain `VesselIntelEvent`s (`vesselEvents.ts`)
  into the FSM pipeline. A scenario can give one vessel its own FSM profile
  (`fsmOverrides` → `VesselAiStateData.fsmConfig`) without touching the class registry.
- **New encounter:** add an `EncounterDefinition` (trigger event + ship ids, responder ids,
  `EncounterTuning` overrides) to the scenario's `encounters`; new trigger kinds start as a
  detector in `gameplayEvents.ts`. Example: `src/gameplay/sandboxEncounter.ts`.
- **New player-facing text:** a key in `src/i18n/locales/es.ts`, `en.ts` and `ca.ts`, read with
  `t()` (or `data-i18n` in templates); tables of labels use getters. See [I18N](I18N.md).
- **Dev-only UI:** import it dynamically inside an `import.meta.env.DEV` branch (as the naval
  sandbox in `GameSession` does) so production builds drop the code, CSS and precache entry.
- **New station:** add it to `STATIONS` (`src/ui/stations.ts`: camera, kind, key), a panel
  implementing `StationPanel` in `src/ui/stationPanels.ts` (created lazily by `Hud`), and any
  camera in `src/rendering/`. Availability comes only from the snapshot (`stationAvailability`).
- **HUD contract:** `Hud` reads snapshots plus a reused `HudView` and acts only through `HudHost`
  (actions via `ActionState.trigger`, or `Command`s via `GameSession.issue`); it never stores
  simulation truth. Crew reports come from `ReportGenerator` (pure snapshot diffing).
