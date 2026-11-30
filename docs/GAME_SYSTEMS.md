# Game systems

Observable behaviour per system. Numbers live in code: simulation limits and rates in
`src/simulation/config.ts`, helm steps and key repeat in `src/ui/helmController.ts`
(`DEFAULT_HELM_SETTINGS`). Do not copy values here.

## Navigation

- The player orders heading, speed and depth; the boat eases toward each order (sense of weight),
  never jumps, and never exceeds configured limits.
- Submerged top speed (electric) applies in every phase except `surfaced`.
- **Depth is keel depth**, as on the boat's depth gauge: surfaced at trim reads the draught
  (`dive.surfacedDraughtM`, equal to the model's). Depth orders are 0 (surface) or at least
  periscope depth (`dive.minSubmergedDepthM`); `Q`/`E` step 0 → periscope depth → the 5 m grid.
  The periscope band (`periscopeDepthMinM..Max`) is checked against the model: tower under,
  raised attack periscope head out.
- Diving is physical, not an animation (`src/simulation/diving.ts`, tuning in `DiveConfig`):
  main ballast floods/blows at finite rates against the reserve buoyancy of casing and tower;
  once awash the hydroplanes (authority grows with speed, trim pumps at rest) drive depth along
  a braking curve, so the boat accelerates, brakes before the ordered depth and holds it within
  ±0.3 m without oscillating. Surfacing rises on the planes to `blowStartDepthM`, then blows.
- `X` (touch `ALM`) orders an alarm dive: no preparation, fast flooding, steeper bow-down trim,
  to at least `crashDiveDepthM`.
- Phases (`DiveState`): surfaced → preparingDive → diving / crashDiving → levelingOff →
  submerged, plus ascending (between submerged depths) and surfacing. Any order can interrupt or
  reverse a manoeuvre without jumps in depth, speed or attitude.
- Trim follows vertical vs. forward speed and the planes; heel follows turns (outward surfaced,
  inward deep). Both are second-order smoothed and part of the simulated state.
- Measured durations (6 kn, 1×) are asserted in `tests/unit/diving.test.ts`.
- The helm always answers, even at very low speed (accessibility aid).
- The periscope mast is raised and lowered manually (`P`, HUD toggle chip, or touch `PER`) and
  eases smoothly at the configured rate (`periscopeExtendRatePerS`).
- Each of the five torpedo tubes (bow I–IV, stern V) runs an independent deterministic visual
  state machine (`CLOSED → OPENING → OPEN → FIRING → EMPTY_OPEN → CLOSING`, `TorpedoTubeController`)
  driven by `G`, the HUD chip or touch `TUB` with configurable open/close durations and subtle
  hydraulic stagger. Compact flush bow shutters (`Außenklappen`) unseat slightly and retract aft
  along hull-hugging guide tracks (minimal lateral silhouette), while top-hinged circular inner
  muzzle doors (`Mündungsklappen`) pivot upward inside the recessed bay at LOD0 to expose
  multi-ring steel bores, bronze guide rails and seated warhead noses (hidden once fired).
- `T` cycles test launches through bow tubes I–IV and `R` (touch `STR`) fires stern Tube V astern
  once open. Torpedoes slide strictly down their bore axis before blending onto the simulation run,
  emitting restrained localized underwater turbulence, short-lived bubble clusters and counter-rotating
  propeller wakes.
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
  (reload). Telegraph: `0`–`5` stop…flank, `6`–`9` astern slow…full. `Backspace` pauses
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
  boat's heave, pitch and roll.

## Title screen

- `src/ui/mainMenu.ts` + `src/rendering/menuScene.ts` (off with `?skipmenu`, `?navalfx`,
  `?depthtest`). Two-shot overcast early-morning North Atlantic 3D sequence inside one preloaded
  scene (`PERISCOPE_IDLE` → `CINEMATIC_TRANSITION` → `SUBMARINE_REVEAL` → `MAIN_MENU_IDLE`),
  reusing the canonical in-game WWII merchant cargo ship (`MerchantShip` with funnel smoke),
  Type VIIC (`Uboat`), displaced `Ocean`, `Environment`, `SurfaceWake` and subtle rain, with a
  matching 2D Canvas fallback (`src/ui/titleBackdrop.ts`) on `low` quality or when 3D
  initialization fails; respects `prefers-reduced-motion`.
- Gate & transition: opens with a black fade-in (`TITLE_TIMING.introFadeInS`) onto the circular
  periscope mask and etched reticle tracking the merchant ship while `"Legionnaire"` (`MENU_THEME`)
  and ocean ambience start on load (retrying on first gesture if autoplay is blocked). Any input
  contracts the iris shut to hide the camera switch, plays the mechanical cue, keeps the theme
  uninterrupted and crossfades to surface ambience as the iris opens onto the Type VIIC and
  left-aligned navigation (Begin patrol, Options, Credits); pause and Game Over skip the gate.
- Begin patrol: theme and ambience fade, dive klaxon plays, menu 3D scene disposes cleanly before
  the patrol scene is created under the blackout, then the blackout lifts (`TITLE_TIMING`).

## HUD

Naval command interface (Silent Hunter III art direction, SH IV ergonomics; original artwork):

- Bottom command strip: ten station buttons (command room, bridge, periscope, chart, hydrophone,
  weapons, crew, damage, log, free camera) with tooltips, key caps and disabled state; a
  contextual row per station; three functional SVG instruments — engine telegraph (lever = order,
  red pointer = actual speed), compass (needle = heading, brass marker = ordered course, drag to
  order) and depth gauge (periscope band, amber/red bands from `maxDepthM`, drag to order, presets
  Surf/Peri/Hold/Dive/Alarm); status lamps (drive, ballast, trim, alarm, depth limit); periscope and
  tube-door toggles with torpedo counts; time controls (pause, ×1/×2/×4/×8, elapsed time).
- Ordered and actual values are always separate (`ORD` readout, marker vs needle).
- Not simulated, and shown as such rather than faked: hull, battery, fuel, compressed air, air
  quality, silent running, contacts/detection, hydrophone data, crew, damage, radio, date.
- Communications log (top left): timestamped crew reports derived from simulation transitions
  (`src/ui/reports.ts`); order confirmations wait until the order settles; repeats fold to ×n;
  collapsible, opacity slider, history (`F9`). The captain's log keeps the full journal.
- Stations: periscope/bridge optics (mask, reticle, bearing ring, notepad, firing panel), chart
  (own track, waypoints, ruler, notes, steer-to-waypoint, no contacts), weapons (tube schematic,
  doors, firing interval), crew & damage (compartment schematic), hydrophone (shell), log (orders,
  journal, patrol summary, radio), help (`F1`).
- Illumination: standard, red night (`L` or pause menu, persisted) and emergency (automatic while
  the simulation reports an alarm dive; steady, no flashing).
- Modes: full, minimal (free camera), hidden (`I`). Responsive: desktop and landscape tablet
  first; compact instruments and collapsible station row on short/narrow screens; portrait shows
  an orientation hint. `prefers-reduced-motion` removes needle and panel transitions.
- Writes to the DOM only when a displayed value changes; needles move by CSS transform.
- Pause menu: resume, restart, display (quality, lighting), audio, interface (panel lights, UI sound
  volume), controls. Debug overlay with `` ` `` or `?debug`.

## Art direction

Sober Atlantic: grey-blue, dark steel, haze, wide horizon, natural light; period-inspired
instruments without ornament. Lighting presets live in `src/rendering/lighting.ts` (`day`,
`overcast`, `sunset`, `night`) and graphics profiles in `src/rendering/quality.ts`. The displaced
ocean shares its 5-wave spectrum with hull buoyancy and stays translucent enough to read a
submerged boat from the external camera; the hull wets with clear-coat sheen and darkens with depth.

Dive visuals (`src/rendering/diveVisuals.ts` tuning, `diveEffects.ts` pools) react only to the
simulated depth, vertical speed and ballast rate plus the local wave height:

- Wave heave/pitch/roll decay with depth (orbital motion); trim and heel come from the simulation.
- Vent spray from the casing while the tanks flood near the surface; waterline foam where the
  casing or tower cuts the surface; rising bubbles from vents and flood ports underwater; runoff
  from the casing holes and deck edge after surfacing. Emission scales with the graphics profile.
- The stern wake and bow foam fade out as casing and tower go under.
- Hydroplanes follow the simulated planesman.
- Air/underwater atmosphere blends over a thin band around the camera's local surface and darkens
  with camera depth; it depends on the camera, never on the boat's depth.

## Naval effects

Presentation only: gameplay damage (`NavalShipState.damageState`, list, sinkage) drives it and is
never written back. Tuning: `src/rendering/naval/navalFxConfig.ts`; per-class look and timing:
`shipProfiles.ts` (seven profiles; only the merchant model exists, the rest are sandbox-only).

- A torpedo impact raises a layered explosion at the struck side: a brief flash (point light on
  the hulls, warm glow on the sea), a shader water column (ballistic rise, ragged crown, curtain
  collapse, noise erosion), a thrown-water fringe whose landings raise secondary splashes, hanging
  mist, a short fireball and smoke from the breach, 3D tumbling timber/crate/steel wreckage whose
  buoyant pieces bob on the waves as flotsam, a jagged petaled 3D hull breach with an upward-fanning
  scorch halo and smoldering inner glow, an underwater bubble cloud, and foam with a shock ring and
  ripples drawn by the ocean shader on the displaced surface.
- Sinking (`SinkingController`) and progressive structural breakup (`BreakupController`, tuning in
  `BREAKUP_CONFIG`): AFLOAT → DAMAGED (gameplay `damaged`: lists, stays afloat) → UNSTABLE
  (`heavilyDamaged`: list grows, the hull rolls, lights flicker out) → SINKING (bow first, stern
  first, even keel or capsize, seeded per ship; flooding accelerates into a final plunge, cargo
  hatches blow open or wash off, rigging snaps, funnel and masts collapse, lifeboats drop and float
  free, engine boilers erupt with steam on flooding, and the hull girder cracks open exposing jagged
  interior bulkheads before snapping cleanly in two) → SUBMERGED (the broken wreck settles to its
  rest depth, visible underwater). Phases only move forward; further hits shudder the hull and hurry
  flooding but never reset it.
- Gameplay foundering (`src/simulation/ships.ts`, `DEFAULT_SHIP_DAMAGE_CONFIG`): a mortally
  damaged (`heavilyDamaged`) ship stays afloat for `founderS`, then becomes `sunk`: stopped and no
  longer a target, so torpedoes run over the wreck. Each further hit cuts the remaining time. The
  presentation paces itself (bounded, smoothly) to go under just before the gameplay deadline.
- Breaches above water smoke and burn (oil tankers black), steam when they go under; escaping air
  bubbles and hull foam follow the flooding rate and linger over the wreck. Wave motion fades as
  the hull floods. A mortally hit ship loses way gradually.
- Scorch marks stay on the struck hull sections through listing, breakup and sinking. From above,
  the wave surface clips the submerged part of each mark. Underwater, the same marks follow the
  wreck with the scene's lighting and fog.
- Effects live in world space (camera switches never reset them) and draw after the ocean while
  sharing its depth. Budgets scale with graphics quality and camera distance.
- Dev sandbox (`?navalfx`, development builds only): vessel profile, sinking variant, explosion
  and replay, damage / sink / reset / follow gameplay, sinking speed, quality, and above /
  waterline / below viewpoints. The debug overlay shows live explosions and particles.

## Audio

- The first click, tap or key press unlocks audio. The opening theme gives way to a patrol track.
  A dive changes the score and plays the klaxon. The hull creaks as the boat goes underwater.
- Waves and surface diesel give way to muffled hull ambience underwater. The sea bed follows the
  camera's eye, not the boat: crossing the waterline swaps the bed (with hysteresis so wave bob
  does not flap it) and sweeps a low-pass over outside sounds (sea, diesel); music, klaxon and
  creak are unfiltered. The diesel is audible when the boat is moving on the surface. The sonar cue is reserved for future contact feedback.
- Naval cues are spatial: explosion, falling water, secondary splashes, steam, final plunge and
  metal groans (the hull creak, pitched down) play at their world position with inverse-distance
  attenuation, air absorption, a speed-of-sound delay (faster with the camera underwater) and the
  camera's underwater low-pass; fire crackle and escaping-air loops follow the strongest source.
  They are synthesized at runtime (`src/audio/navalSynth.ts`); tuning in `NAVAL_AUDIO`.
- Torpedo tube and launch cues use eight separately preloaded local PD / CC BY 4.0 recordings
  (`public/assets/audio/sfx/torpedo/`, manifest in [ASSETS](ASSETS.md#torpedo-tube--launch-audio-manifest)):
  unlock, door opening, open complete, launch impact, underwater turbulence, continuous looping
  torpedo propulsion attached to each moving torpedo's tail, door closing and close complete.
  Spatial emitters attach to each tube muzzle / torpedo with distance attenuation, deduplication,
  clean disposal and perspective-aware filtering (`underwater`, `aboveWater` and hull-conducted
  `interior` station listening).
- **Audio** in the pause menu provides **Master volume** and **Mute audio**. Both preferences
  persist locally across restarts and reloads. Pausing or hiding the tab suspends playback.
- The MP3s are [bundled locally](ASSETS.md#audio-library) and precached in production.
