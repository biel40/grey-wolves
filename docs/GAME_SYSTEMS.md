# Game systems

Observable behaviour per system. Numbers live in code: simulation limits and rates in
`src/simulation/config.ts`, helm steps and key repeat in `src/ui/helmController.ts`
(`DEFAULT_HELM_SETTINGS`). Do not copy values here.

## Navigation

- Engine orders set a shaft regime, not a speed (`propulsion.ts`): shafts spin up/down at finite
  rates and rest before reversing; screw thrust against hull resistance moves the full mass, so
  the boat gathers way over minutes and coasts after all stop. Calibrated on `TYPE_VIIC` (17.7 /
  7.6 kn); diesels only while `surfaced`, electric motors otherwise. `W`/`S` speed orders set rpm.
- **Depth is keel depth**, as on the boat's depth gauge: surfaced at trim reads the draught
  (`dive.surfacedDraughtM`, equal to the model's). Depth orders are 0 (surface) or at least
  periscope depth (`dive.minSubmergedDepthM`); `Q`/`E` step 0 → periscope depth → the 5 m grid.
  The periscope band (`periscopeDepthMinM..Max`) is checked against the model: tower under,
  raised attack periscope head out.
- Diving is physical, not an animation (`src/simulation/diving.ts`, tuning in `DiveConfig`):
  main ballast floods/blows at finite rates against the reserve buoyancy of casing and tower;
  once awash the hydroplanes (slewing actuators, authority grows with speed; trim pumps at rest)
  drive depth on a braking curve: the boat accelerates, brakes and holds the order within ±0.3 m. Surfacing rises on the planes to `blowStartDepthM`, then blows.
- `X` (touch `ALM`) orders an alarm dive: no preparation, fast flooding, steeper bow-down trim,
  to at least `crashDiveDepthM`.
- Phases (`DiveState`): surfaced → preparingDive → diving / crashDiving → levelingOff →
  submerged, plus ascending (between submerged depths) and surfacing. Any order can interrupt or
  reverse a manoeuvre without jumps in depth, speed or attitude.
- Trim follows vertical vs. forward speed and the planes; heel follows turns (outward surfaced,
  inward deep), both smoothed simulated state. Durations (6 kn): `tests/unit/diving.test.ts`.
- Steering (`steering.ts`): the helmsman meets an ordered course on a braking curve (no
  overshoot) or the rudder is ordered directly. Authority comes from flow past the rudders (speed
  plus screw wash): no pivoting at rest, reversed astern, outward drift and speed loss in turns.
- Route (`route.ts`): only orders the course to each waypoint; a course or rudder order cancels it.
- The periscope mast is raised and lowered manually (`P`, HUD toggle chip, or touch `PER`) and
  eases smoothly at the configured rate (`periscopeExtendRatePerS`).
- Torpedo shutters (`TorpedoTubeController`, bow I–IV & stern V) run 6-state visual machines
  (`G`/HUD/touch `TUB`), auto-closing on diving or at `>= maxTorpedoOperationalDepth`.
- Bow armament (`torpedoSystem.ts`, `DEFAULT_TORPEDO_ARMAMENT_CONFIG`): four tubes (`T I`–`T IV`:
  `READY`/`FIRING`/`EMPTY`/`RELOADING`/`DISABLED`), finite ammo (`4` loaded + `8` reserve), `2 s`
  global interval, sequential single-tube `35 s` sim-clock reload queue (non-blocking) and `< 20 m`
  depth lock. `T` fires bow, `R` (`STR`) stern V; `torpedoEvents` drives audio & crew reports.
- Pause freezes the simulation; a hidden tab pauses automatically.

## Controls

Keyboard bindings are reconfigurable (`KeyBindings`, keyed by `KeyboardEvent.code` with a `key`
fallback; defaults in `src/core/input/keyBindings.ts`). Player-facing table: [README](../README.md#controls).

- Contextual layers (`src/core/input/inputContext.ts`): `command`, `optics` (bridge/periscope:
  arrows train, `Tab` zooms) and `freeRoam` (WASD/QE/Shift/Ctrl move the camera; Shift chords off).
  A disabled action leaves the key to the browser. Full list: `helpReference` (`src/app/controls.ts`), shown with `F1`.
- Conflict resolution: WASD/QE stay the helm; the suggested S/D/A/P depth orders are Shift chords
  (`⇧S` surface, `⇧D` dive, `⇧A` hold, `⇧P` periscope depth); `P` keeps raising the periscope;
  `C` stays the free camera; `F12` is left to the browser (HUD toggle is `I`); `M` mirrors `F5`
  (reload). Telegraph: `0`–`5` stop…flank, `6`–`9` back slow…emergency; `,`/`.` direct rudder
  port/starboard, `Z` amidships (`A`/`D` return to steering a course). `Backspace` pauses
  without the menu; `+`/`−` time compression; `Esc` closes the open station first, then the menu.
- Every key has an on-screen equivalent (stations, instruments, presets, context row).
- Held helm keys repeat after a delay, deterministically per tick.
- Input is ignored while a UI control has focus; held keys are released on blur, visibility change
  and context switches. After a pointer interaction with the HUD focus returns to the canvas.
- Touch devices (`pointer: coarse`) get an on-screen helm that emits the same semantic actions.
- Gamepad: not implemented (later).

## Camera

- External follow camera modes (`orbit` and `chase`, switched with `V`) plus an independent 3D
  Free Roam observation camera toggled with `C` (restores the previous follow mode on exit).
- External follow: mouse/touch drag orbits, wheel/pinch zooms.
- Free Roam: `WASD` camera-relative movement, `Q`/`E` descend/ascend, mouse look (pointer lock
  with drag fallback), `Shift`/`Ctrl` fast/precision pace, wheel adjusts base speed, unrestricted
  above and below water with surface/underwater atmosphere switching; submarine helm inputs are
  isolated while the submarine keeps running.
- Station views (`src/rendering/stationCamera.ts`): bridge watch (eye above the bulwark, binoculars
  7×, surfaced only) and attack periscope (eye rides the mast extension, 1.5× / 6×). Both are trained
  with arrows or drag, zoom with `Tab`/wheel, and keep a level line of sight while the eye rides the
  boat's heave, pitch and roll. The attack periscope uses the unified UBOAT-inspired optical system
  (`src/core/periscopeConfig.ts`, `src/rendering/periscopeOpticsPass.ts`, `src/ui/periscopeOptics.ts`),
  shared directly with the main menu intro periscope.
- Camera lens water exit (`src/rendering/cameraWetness.ts`, `src/rendering/cameraWetnessPass.ts`):
  exiting the ocean to the surface triggers a downward-draining water sheet and gravity-sliding
  refractive droplets with rivulets that evaporate cleanly (framed inside the eyepiece in periscope
  view); entering the water does not trigger an entry animation. The pass detaches when dry,
  re-baselines on camera cuts without false splashes, and scales detail across quality tiers.

## Title screen

- `src/ui/mainMenu.ts` + `src/rendering/menuScene.ts` (off with `?skipmenu`, `?navalfx`,
  `?depthtest`). Two-shot moonlit North Atlantic 3D sequence inside one preloaded
  scene (`PERISCOPE_IDLE` → `CINEMATIC_TRANSITION` → `SUBMARINE_REVEAL` → `MAIN_MENU_IDLE`),
  framing the merchant and Type VIIC under a drifting cloud deck (`nightSky.ts`).
  The moon, hull lighting and ocean reflection share a direction in each shot, with a
  matching 2D Canvas fallback (`src/ui/titleBackdrop.ts`) on `low` quality or when 3D
  initialization fails; respects `prefers-reduced-motion`.
- Gate & transition: opens with a black fade-in (`TITLE_TIMING.introFadeInS`) onto the shared
  UBOAT-inspired circular periscope viewport (`PeriscopeOpticsView` + `PeriscopeOpticsPass`)
  tracking the merchant ship at sea level while `"Legionnaire"` (`MENU_THEME`) and ocean ambience
  start on load (retrying on first gesture if autoplay is blocked). Input closes the iris over
  the cut. It reopens on the next usable beat of the playing theme (`MENU_SCORE`), with surface
  ambience, a four-beat camera move and staggered title. Silent playback uses a fixed cut. Missions
  (WIP) is disabled below Begin patrol. Returning from pause or Game Over skips the gate.
- Begin patrol: theme and ambience fade, dive klaxon plays, menu 3D scene disposes cleanly before
  the patrol scene is created under the blackout, then the blackout lifts (`TITLE_TIMING`).

## HUD

Naval command interface (Silent Hunter III art direction, SH IV ergonomics; original artwork):

- Bottom command strip: ten station buttons (command room, bridge, periscope, chart, hydrophone,
  weapons, crew, damage, log, free camera) with tooltips, key caps and disabled state; a
  contextual row per station; Type VII-C painted-steel instrument console with three dual-mode
  critically-damped SVG instruments — **MASCHINEN** (10-order engine telegraph lever + actual-speed
  reply pointer, toggleable to an analog `-4..20 kn` speedometer), **KURS** (360° gyro-repeater
  compass with shortest-arc 359°↔0° wrapping, toggleable to a port/starboard rudder indicator and
  manual helm dial respecting `maxRudderDeg`), and **TIEFE** (dual-scale German _Tiefenmesser_
  switching between `0–200 m` deep navigation with `pressureHull` warning/danger/critical bands and
  `0–25 m` precision periscope scale with mechanical stop pin and clickable out-of-range
  quick-switch); a five-button physical dive control rail (Surf/Peri/Hold/Dive/Alarm) with live
  active/disabled states; status lamps (drive, ballast, trim, helm: course/direct rudder/route leg,
  alarm, depth limit); periscope/door toggles with bow tubes (`T I`–`T IV`) & reserve counter; time
  controls (pause, ×1/×2/×4/×8).
- Ordered and actual values are always separate (`ORD` readout, marker vs needle).
- Not simulated, and shown as such rather than faked: hull, battery, fuel, compressed air, air
  quality, silent running, contacts/detection, hydrophone data, crew, damage, radio, date.
- Communications log (top left): timestamped crew reports derived from simulation transitions
  (`src/ui/reports.ts`); order confirmations wait until the order settles; repeats fold to ×n;
  collapsible, opacity slider, history (`F9`). The captain's log keeps the full journal.
- Stations: periscope/bridge optics (mask, reticle, bearing ring, notepad, firing panel), chart
  (track, route with next leg, distance to go, ETA and Follow toggle, ruler, notes), weapons,
  crew & damage, hydrophone (shell), log (orders, journal, patrol summary, radio), help (`F1`).
- Weapons station blueprint (`typeVIICBlueprint.ts`): Type VII C starboard elevation plus an
  aligned longitudinal section of the compartments, beige linework on olive drab. Live indicators
  sit in their own layer (lamp colours, instrument type, leader lines to plates I–V): the loaded
  torpedo in each tube (slides in while reloading, runs out on launch), outer doors, disabled
  tubes and the eight bow reserve torpedoes (bow-room floor first, upper-deck containers last).
  Sources and deviations: [TYPE_VIIC_REFERENCE](TYPE_VIIC_REFERENCE.md#weapons-station-blueprint).
- Illumination: standard, red night (`L` or pause menu, persisted) and emergency (automatic while
  the simulation reports an alarm dive; steady, no flashing).
- Modes: full, minimal (free camera), hidden (`I`). Responsive: desktop and landscape tablet
  first; compact instruments and collapsible station row on short/narrow screens; portrait shows
  an orientation hint. `prefers-reduced-motion` removes needle and panel transitions.
- Writes to the DOM only on value changes; needles use CSS transforms. External Submarine Position
  Indicator (`submarinePositionIndicator.ts`): `U-BOAT` + depth + edge arrow below 30 m (Interface setting).
- Pause menu: compact navigation dialog (resume, shared settings, controls, scenario lighting,
  restart and return to main menu with confirmation). Dev overlay: `` ` `` cycles readouts/vectors.

## Art direction

The sandbox starts under the title screen's moonlight unless overridden by `?lighting=`.
Lighting presets live in `src/rendering/lighting.ts` (`day`,
`overcast`, `sunset`, `night`) and graphics profiles in `src/rendering/quality.ts`. Ocean and
underwater optics are centralized in `src/rendering/oceanOptics.ts` / `oceanOpticsGlsl.ts` and
shared by `ocean.ts`, `seabed.ts`, `underwaterAtmospherePass.ts` and vessel/debris/torpedo materials
via `UnderwaterOpticsPlugin` (Beer-Lambert transmittance, North Atlantic in-scattering, caustics,
Fresnel surface with quality-tiered refraction RTT, underside Snell's window + TIR, waterline split;
dev scene: `?oceantest`). The ocean grid follows the focus (the camera in free roam); each wave is
displaced only where the local grid spacing samples it (`oceanGrid.ts`, `OCEAN_WAVE_LOD`) and the
rest is shaded per pixel from the same world-anchored spectrum, faded by pixel footprint, so moving
the camera never shifts or aliases the sea. Geometry too far or too deep to see fades into the
far-field water colour (`OceanOpticsUniforms.setFarField`), never a silhouette darker than water.

The Type VIIC wears Dunkelgrau 51 a few weeks into an Atlantic patrol: about 95 % of the topside
paint intact, wear localized where it physically starts (`HULL_WEAR` in `uboatTextures.ts`). Rust
weeps down from slot lips, patchy weld seams, the anchor pocket, bow shutters and the tower foot;
small clustered chips (primer rim, dark rust or bare-steel core) gather at the bow, stern, deck
margin, waterline and tower rim; salt crust, grime in recesses and tiled micro-scratches (detail
map) finish it. Rust, salt and timber are matte and non-metallic; the ORM alpha marks them porous.
`HullWetnessPlugin` darkens and glosses paint and deck per fragment below the local wave surface
and through a speed-dependent splash band with an irregular edge, porous texels more and duller,
plus the residual soak that dries after surfacing (`DEFAULT_HULL_WETNESS_CONFIG`).

Dive visuals (`diveVisuals.ts` tuning, `diveEffects.ts` pools) follow only the simulated state:

- Heave/pitch/roll in the sea are damped oscillators driven by the ocean field sampled along the
  hull (`stepSubmarineSeaMotion`); below the surface each wave decays as exp(-k·depth).
- Vent spray while flooding near the surface; waterline foam where casing or tower cut it;
  bubbles only with an air source (venting, blowing, screw cavitation at high rpm in shallow
  water); spray where the stem slams into a sea; runoff after surfacing. Scales with quality.
- The stern wake stays where it was laid, spreads and fades; way or screw wash raise it (`wake.ts`).
  Wake and bow foam fade out as casing and tower go under; hydroplanes and rudders show
  the simulated actuator angles; screws turn at the simulated shaft rpm (outward, reversed astern)
  with a per-frame step cap and a local blur disc (off on low quality) against strobing.
- Air/underwater transitions follow the dynamic local wave height at the camera without collapsing
  global scene lighting; every submerged surface attenuates by its own water-column depth.

## Naval effects

Presentation only: gameplay damage (`NavalShipState.damageState`, list, sinkage) drives it and is
never written back. Tuning: `src/rendering/naval/navalFxConfig.ts`; per-class look and timing:
`shipProfiles.ts`. Deck guns: [naval artillery](NAVAL_ARTILLERY.md). Sectional damage, destroyer
sinking/breakup and funnel smoke: [naval damage](NAVAL_DAMAGE.md).

- A torpedo impact raises a layered explosion (flash, shader water column, secondary splashes, mist,
  fireball/smoke, buoyant 3D wreckage, a torn hull opening with scorch halo, underwater bubbles
  and ocean-shader foam/ripples). The opening persists through sinking and breakup and shows the
  struck compartment's interior ([naval damage](NAVAL_DAMAGE.md#presentation)).
- Sinking (`SinkingController`) and breakup (`BreakupController`): AFLOAT → DAMAGED → UNSTABLE →
  SINKING (seeded variant, collapsing funnel/masts, blown hatches, lifeboats, boiler steam, hull
  fracture) → SUBMERGED. Phases only advance; further hits speed flooding. Merchant foundering uses
  a hit-shortened countdown; sectional destroyers founder and descend to the seabed ([naval damage](NAVAL_DAMAGE.md)).
- Breaches smoke/burn above water, steam as they go under and vent air bubbles once flooded; bubbles and foam track flooding; scorch marks
  persist on struck sections. Effects scale with quality. Dev sandbox: `?navalfx`.

## Audio

[Audio](AUDIO.md) covers the recorded dive sequence, listening perspectives, naval cues and controls.
