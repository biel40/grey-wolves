# Project state

**Cut:** 2026-11-30. The code is the source of truth. Behaviour: [GAME_SYSTEMS](GAME_SYSTEMS.md);
contracts: [ARCHITECTURE](ARCHITECTURE.md); reasons: [DECISIONS](DECISIONS.md).

## Milestones

| Milestone            | Status                                                                                      | Detail                                                                                                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0 Foundation        | Done                                                                                        | [roadmap](ROADMAP.md#m0)                                                                                                                                                                                                                                                                                                        |
| M1 Basic navigation  | Implemented, **pending owner review**                                                       | [M1 evidence](milestones/M1.md)                                                                                                                                                                                                                                                                                                 |
| M2 Ocean & periscope | Next — **not authorized**                                                                   | [roadmap](ROADMAP.md#m2)                                                                                                                                                                                                                                                                                                        |
| M3, M5–M6            | Not started                                                                                 | [roadmap](ROADMAP.md)                                                                                                                                                                                                                                                                                                           |
| M4 HUD, sound & PWA  | Audio implemented                                                                           | [audio](GAME_SYSTEMS.md#audio)                                                                                                                                                                                                                                                                                                  |
| Navigation overhaul  | Phases 1–6 done ([acceptance](milestones/navigation-overhaul.md)), **pending owner review** | [1](changes/2026-12-03-navigation-physics-core.md), [2](changes/2026-12-03-navigation-mechanical-animation.md), [3](changes/2026-12-03-navigation-sea-interaction.md), [4](changes/2026-12-03-navigation-wakes-audio.md), [5](changes/2026-12-03-navigation-hud-waypoints.md), [6](changes/2026-12-03-navigation-validation.md) |

## Working

- Naval command interface (SH III/IV inspired, original art): command strip, twelve stations
  (including Deck Gun and Flak), functional telegraph/compass/depth gauge, bridge, gun and
  periscope optics, chart, weapons, crew & damage, log, comms log, time compression, night/emergency
  lighting. See [HUD](GAME_SYSTEMS.md#hud).

- Naval testing sandbox (North Atlantic): procedural Type VIIC submarine (U 96, 4th patrol) with 4
  LODs, animated fittings (propellers, rudders, hydroplanes, periscopes, five outer torpedo shutters),
  PBR materials and off-main-thread Web Worker texture generation ([TYPE_VIIC_REFERENCE](TYPE_VIIC_REFERENCE.md)),
  localized patrol weathering with a porous-surface mask and a per-fragment waterline wet film
  ([art direction](GAME_SYSTEMS.md#art-direction)).
- Procedural WWII merchant cargo ship (`SS Northwood`) with modular hull sections, weathered PBR
  hull/superstructure/deck/damage textures with micro-detail maps, wave buoyancy, simplified
  oriented-box collision hull, torn hull openings exposing per-compartment interiors
  ([naval damage](NAVAL_DAMAGE.md#presentation)), progressive structural breakup
  (hull fracture in two, collapsing funnel/masts, blown hatches, floating lifeboats and 3D flotsam)
  and procedural sinking presentation.
- Enemy naval AI, perception & Royal Navy destroyers (G-class `HMS Griffin H31` & 1941 Tribal-class
  `HMS Cossack G03`): extensible vessel class registry (`vesselClasses.ts`, `destroyerArchetypes.ts`),
  autonomous waypoint navigation (`vesselNavigation.ts`), modular deterministic FSM (`vesselFsm.ts`/
  `vesselAi.ts`), `NavalDetectionSystem` (`navalDetection.ts`) with per-class sensor config, 3D visual
  LOS/submersion/weather/fog checks, logical smoke/explosion/damaged-vessel stimuli
  (`navalStimuli.ts`), acoustics and active ASDIC sonar, per-ship Contact Registry
  (`navalContacts.ts`), `TargetingSystem` (`targetingSystem.ts`), single/twin 4.7-inch & 4-inch HA/LA
  batteries, stern depth-charge ASW runs (`depthCharges.ts`), [three detail levels for both classes](DESTROYER_REFERENCE.md)
  and dev-only inspectors (`?aidebug`, `?destroyer`, `?destroyer&class=both`, `?encounter`).
  See [naval AI](NAVAL_AI.md).
- Sectional structural damage, 5-state survival (`OPERATIONAL` → `DAMAGED` → `CRITICAL` →
  `DOOMED` → `SUNK`) and progressive compartment flooding for G-class, Tribal-class and merchant
  freighters (`vesselClasses.ts`), with persistent breaches, failed fittings, propulsion/weapon loss,
  irreversible sinking guarantees, fractures, contextual HUD contact status (`Hundimiento irreversible`
  when doomed) and deduplicated crew comms confirmations. Physics runs on fixed ticks regardless of
  camera view and wrecks remain visible through seabed settling. See [naval damage](NAVAL_DAMAGE.md).
- Modular convoy & escort system (`navalGroups.ts`, `formationSteering.ts`): configurable
  data-driven naval groups (`spawnNavalGroup`), moving formation station-keeping through turns,
  [hull collisions and avoidance](COLLISIONS.md), persistent vessel damage with damaged-ship convoy speed pacing,
  [group alerts](NAVAL_AI.md#convoy-alerts) with persistent escort search and merchant manoeuvres,
  automatic post-sinking wreck removal into `SimulationSnapshot.wrecks` (preserving HUD & Game Over
  tallies via `tallySinkings`), clean group dissolution, and dev-only 3-merchant + 2-destroyer
  convoy sandbox (`?convoy`) with multi-vessel inspection and group telemetry overlay.
- Sandbox patrol & hostile encounter: HMS Griffin patrols ~2.6 km away with autonomous perception
  enabled (`trainingScenario.ts`), detecting surfaced boats during patrol, reacting to smoke or
  ship damage/foundering (`gameplayEvents.ts`, `encounters.ts`), engaging surfaced boats with
  4.7-inch guns and submerged contacts with depth charges, searching on lost contact and resuming
  patrol when clear. Contracts: [ARCHITECTURE](ARCHITECTURE.md#contracts).
- Naval artillery & Type VIIC 8.8 cm SK C/35 deck gun: reusable mount FSM (`artilleryMount.ts`),
  RK2 ballistics with swept wave/hull collisions (`artilleryProjectiles.ts`), 6-zone ship damage
  (`artilleryImpacts.ts`), articulated `DeckGunStation` (`F10`/`U`) with aim assist, enemy G-class 4.7″ & Tribal
  twin 4.7″/4″ batteries with per-barrel 4-stage recoil, per-class profiles
  (`navalArtilleryProfiles.ts`), 5-layer spatial audio (`artilleryAudioController.ts`,
  `listenerCoherence.ts`), organic flashes (80–150 ms), detached smoke and pooled local lights +
  ocean water flashes (`artilleryFx.ts`). See [naval artillery](NAVAL_ARTILLERY.md).
- Merchant foundering uses a configurable countdown shortened by further hits.
  See [naval effects](GAME_SYSTEMS.md#naval-effects).
- Naval impact audiovisual & underwater blast hydrodynamics (`src/core/navalImpactRegistry.ts`,
  `src/simulation/blastHydrodynamics.ts`, `impactEffects.ts`, `impactAudioController.ts`,
  `hullImpactResponse.ts`, `submarineDamageFx.ts`): multi-phase shell impacts, hull-conformed scars,
  volumetric water columns, pulsating cauliflower underwater gas domes with multi-size/rising bubble
  columns & localized world turbidity, FPS-independent 5-stage submarine 3D hydrodynamic blast
  reaction/recovery with autopilot suppression & consecutive-salvo saturation, camera-specific
  reactions, 16-category spatial audio and `?impacttest`/`?blasttest` lab. See
  [NAVAL_IMPACT_AUDIOVISUAL](NAVAL_IMPACT_AUDIOVISUAL.md).
- Naval explosions, destruction & sinking: depth/size/severity-scaled multilayer torpedo blasts
  at the exact collision point (3D flash core, sparks, steel shards, thin-instanced 3D water plume
  with crown curl-over, shock-vapor skirt, normal relief & waterline/underwater attenuation,
  underwater Fresnel shock shell, ocean heave/foam/ripples), 3D buckled/charred breaches with
  exposed ribs & recessed ember clusters, 4 visual destruction tiers with real two-body splits on
  destroyers and merchants, multi-focus fires + embers + `shipFireLight` (2-light cap) + ocean
  fire reflections (`uNavalFire[4]`) + progressive submersion quenching, layered licensed audio
  (`explosionBody`, `debrisHit`, `hullBreak`) and `?navalfx` sandbox (single/replay/salvo/high/under-keel/lighting).
  See [naval effects](GAME_SYSTEMS.md#naval-effects), [naval damage](NAVAL_DAMAGE.md) and [ASSETS](ASSETS.md#torpedo-impact--water-explosion-audio-manifest).
- Torpedo tubes, finite ammunition & sequential reload: four independent bow tubes (`T I`–`T IV`,
  `READY`/`FIRING`/`EMPTY`/`RELOADING`/`DISABLED`, `src/simulation/torpedoSystem.ts`), `12` total
  bow torpedoes (`4` loaded + `8` reserve, zero regeneration/duplication), `2.0 s` global launch
  interval, automatic single-tube `35 s` simulation-clock reload queue (non-blocking for other
  `READY` tubes, respecting pause & time compression), `< 20 m` operational depth lock, compact
  WWII naval HUD tube indicators with countdown/progress and reserve readout, and differentiated
  recorded audio/crew feedback (`TORPEDO_FEEDBACK_AUDIO`). Centralized tuning in
  `DEFAULT_TORPEDO_ARMAMENT_CONFIG` (`src/simulation/config.ts`).
- Torpedo tube & launch polish: independent 6-state per-tube visual state machines (bow I–IV,
  stern V), hull-proportioned flush outer shutters with curved guide rails plus recessed circular
  inner muzzle doors (`90°` clear) and multi-ring bore interiors, 3D submarine-pose-aligned tube
  spawning and 5-state hydrodynamic trajectory FSM (`EJECTING` → `ADJUSTING_DEPTH` → `CRUISING` →
  `IMPACTED`/`EXPIRED`) with curved depth transition, dynamic 3D pitch orientation, 3D swept hull
  collisions, C1/C2 bore-aligned emergence, anti-aliased twin propellers, pooled irregular bubble
  clusters/micro-fizz/posterior turbulence veils and world-space curved `G7a`/`G7e` wakes
  responding to underwater lighting, plus 10 preloaded PD / CC BY 4.0 spatial audio clips.
  See [navigation](GAME_SYSTEMS.md#navigation) and [ASSETS](ASSETS.md#torpedo-tube--launch-audio-manifest).
- Displaced ocean shader sharing the wave spectrum with vessel buoyancy (heave, pitch, roll),
  dynamic bow foam collar, curved stern wake, clear-coat hull wetness and diesel exhaust smoke.
- Four lighting presets (moonlit `night` by default in the sandbox, `day`, `overcast`, `sunset`) with PBR IBL
  and dusk/night vessel navigation lights; three graphics quality profiles (`low`, `medium`, `high`)
  switchable live in the pause menu or via `?quality=` / `?lighting=`.
- Physical navigation: SH III-style engine orders, thrust/inertia, rudder, course, chart-route and
  convoy-autopilot steering (selectable chart convoys, radio/visual tracking, safe standoff & HUD
  indicator), no pivoting at rest ([navigation](GAME_SYSTEMS.md#navigation)). Ordered/actual heading,
  speed and depth. Physical diving/surfacing (ballast, hydroplanes, trim/heel, alarm dive `X`) with
  dive-state HUD and simulation-driven foam, bubbles, vent spray and runoff.
- Procedural seabed, hydrostatic pressure & submarine implosion: deterministic shared bathymetry
  (`getSeabedDepthAt`, presets for shallow / continental shelf / deep Atlantic) driving seamless
  2:1 LOD-stitched chunked terrain with natural sand/mud/rock shading, multi-point hull seabed
  collision (bow/stern/keel/bilge, gentle resting, impact damage, localized sediment clouds),
  physical hydrostatic pressure differential (`P_atm + rho * g * depth`), seeded variable vessel
  hull resistance, nonlinear progressive overdepth damage & flooding, escalating creak/deformation
  audio and camera vibration, deep-water light/fog attenuation & suspended particles, fast
  non-pyrotechnic hull implosion VFX/SFX, Silent Hunter-inspired **SUBMARINE LOST** Game Over
  dossier with restart/menu lifecycle, extended depth/UKC/hull HUD and dev test range (`?depthtest`).
- External camera (`V` orbit / chase) and Free Roam (`C`, `WASD`, `Q/E`, `Shift`/`Ctrl`, above/below
  water) with swept-sphere vessel collision (sinking/split-synced, interior-domain ready,
  `?camdebug`), keyboard/touch helm, contextual HUD, pause menu, restart.
- Developer overlay (`?debug`, `?debug=vectors`: performance, navigation readouts and vectors),
  production PWA build with offline precache and prompt-to-update.
- Main menu: two-shot moonlit intro (periscope on the merchant, iris, Type VIIC reveal timed to
  "Legionnaire", Scott Buckley, CC BY 4.0) with 2D fallback, controls guide and
  [naval training](MISSIONS.md#naval-training) with local progress. Menu resources are released on
  departure. Return via pause or Game Over. "Age of Wonder" in Credits. See [title screen](GAME_SYSTEMS.md#title-screen).
- Mission **Happy Times** (Rockall, 1941): convoy HX 114 screened by two destroyers
  (`HMS Griffin` G-class & `HMS Cossack` Tribal-class) plus called-in patrols, 25,000 GRT quota then
  westward withdrawal, shorter approach with BdU contact reports on the chart, sunset→night light, debrief
  and best result. See [missions](MISSIONS.md).
- **Wolfpack**: night attack with individual credit, beside four [autonomous allied boats](WOLFPACK_AI.md).
  [Maritime aviation](MISSIONS.md#maritime-aviation) and [Flak](NAVAL_ARTILLERY.md#flak) are operational.
- Load-sensitive diesel and electric recordings, ballast, sea and pressure effects with
  persistent volume controls, mute and temporary [German voices](AUDIO.md#german-command-voices).
- Adaptive patrol soundtrack (17 Scott Buckley tracks, CC BY 4.0) chosen by situation: calm
  surface/submerged, dive, alarm dive, contact, chase, tube doors open, torpedo running, kill, hull
  danger and loss. Streams online only (not precached). See [audio](AUDIO.md).
- Interface in Spanish (default), English and Catalan, chosen in the title-screen Options and
  remembered; every player-facing text comes from typed catalogs. See [translations](I18N.md).

## Limitations and open items

- Type VIIC hull lines are fitted by hand to a generic US Navy schematic (about ±0.1 m), not a
  U 96 lines plan; tower details come from photos. The sawfish emblem colour is disputed (green
  chosen). See [TYPE_VIIC_REFERENCE](TYPE_VIIC_REFERENCE.md).
- The 3D model raises the bow deck 1.6 m above midships; the period plans (and the weapons
  blueprint) show ~0.7 m. Not corrected yet; see
  [TYPE_VIIC_REFERENCE](TYPE_VIIC_REFERENCE.md#weapons-station-blueprint).
- Periscope and bridge are optical views only: no contacts, detection, fire-control solution or
  hydrophone data; battery, fuel, air, crew and repair parties are not simulated (hull integrity,
  pressure stress and flooding are simulated).
- No save/load; only each mission's best result is stored. Happy Times was won and lost in
  deterministic simulation runs only, and Wolfpack was only won there: balance, pacing and the debrief need the owner's visible play.
- Browsers refuse audio before the first gesture on a fresh visit, so the theme may only start
  with the gate's key press; where autoplay is allowed it plays from the first frame.
- Time compression ×1–×8 runs more fixed ticks per frame; it drops to ×1 on alarm dives, hits and hull contacts.
- The submarine mix uses archival effects and field recordings. The hull stress and tank bubble
  edits use licensed public previews while their original masters require a Freesound account.
  See [audio credits](../public/AUDIO_CREDITS.md).
- Submarine surface wave buoyancy (`seaMotion` in `src/simulation/waves.ts`) is shared between
  simulation and rendering for deck gun aiming and ocean impacts. Merchant wave buoyancy is
  visual. The destroyer also simulates sectional buoyancy.
- The merchant freighter, G-class and 1941 Tribal-class have dedicated models. Other profiles are
  for presentation in the sandbox. The [destroyer review](changes/2026-12-26-destroyer-models.md)
  covered desktop WebGL in the sandbox and Happy Times. The owner still needs to assess wakes,
  two-escort pacing and mobile performance. Compare silhouettes with `?destroyer&class=both`.
- Wolfpack uses [stand-in models](MISSIONS.md#wolfpack) for corvettes,
  troopships, the rescue ship and heavy freighters. Its frame time was measured on one desktop GPU
  only ([figures](PERFORMANCE.md#measurements)); phones are untested.
- Allied boats fire bow torpedoes only, which pass through friendly hulls. Pacing needs the owner's play.
- All synthesized audio (`navalSynth.ts`, UI clicks, `sonar-ping.mp3`) has been removed; unpopulated
  `.mp3` slots (`NAVAL_EXTRA_AUDIO_CUES`, `UI_AUDIO_CUES`) stay silent awaiting licensed recordings.
- The sandbox encounter was verified by deterministic tests; in the browser only the `?encounter`
  panel and the destroyer's initial state were checked (the hidden pane delivers no frames).
  Watching the run-in, its distance visibility through the periscope/free camera and the ~2.6 km
  start range need the owner's check in a visible browser.
- Naval VFX were reviewed in a hidden browser pane (~1 FPS); the look and feel at 60 FPS, the
  audio mix and frame cost still need the owner's check in a visible browser.
- Naval gunfire was verified by deterministic tests and a NullEngine render test; its look at
  distance, through the periscope, the audio mix and the balance (hit rate, `hullHitDamage`)
  need the owner's check in a visible browser. Phase 2 external recordings (`component-vibration`,
  `metal-debris` and dedicated multi-variant impact packs) and optional impact textures remain
  pending manual selection in `src/core/navalImpactRegistry.ts` (`?impacttest`).
- Navigation overhaul: no touch rudder buttons yet; real FPS unmeasured; waves do not
  push the boat sideways or yaw it; hull natural periods are estimates (no Type VIIC source);
  the propulsion, steering and sea-motion tuning needs the owner's feel check in a visible browser.
- PWA installability not verified (needs a real HTTPS deployment).
- Real-device performance not measured in a visible browser yet; see [PERFORMANCE](PERFORMANCE.md).
- Language can only be changed from the title screen (not the pause menu); decimals keep a dot in
  every language; dev panels (`?navalfx`, `?depthtest`, `?debug`) are English only. Catalan and
  Spanish naval terminology still needs the owner's review.
- Lint is oxlint, not ESLint, until `typescript-eslint` supports TS 7.
