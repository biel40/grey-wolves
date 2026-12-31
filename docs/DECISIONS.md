# Current decisions

Each entry: the decision, then why. Change an entry when the decision or its reason changes; keep
superseded context in [changes](changes/), not here.

- **Naval command interface over WASD helm (owner, 2026-11-29).** Silent Hunter III look, SH IV
  ergonomics, original artwork in SVG/CSS (no third-party UI assets, no new dependencies). WASD/QE
  stay the helm and free-camera keys, so the suggested single-letter depth orders became Shift
  chords; browser-reserved F12 is not intercepted. Unsimulated systems are labelled "not
  simulated" instead of being faked. UI sounds load recorded `.mp3` clips from `UI_AUDIO_CUES`
  (`src/audio/uiSounds.ts`), staying silent until assets are registered.
- **Accessible simulation (owner, brief).** Tactical depth without naval procedures; aids on by
  default. Every mechanic must be learnable from the HUD and feedback alone.
- **Pure, deterministic simulation.** `Simulation.step` is framework-free with a fixed 1/30 s tick
  and interpolated rendering, so behaviour is testable without WebGL and reproducible (AC-04).
- **One WebGL context, disposable sessions.** Restart disposes and rebuilds the whole session
  instead of resetting fields, so leaks are provable by test (AC-05) and mobile GPUs are not
  asked for a second context.
- **`src/app/` beside `main.ts`.** Deviation from the brief's tree so composition is importable
  and testable; `main.ts` keeps only side effects.
- **oxlint instead of ESLint.** TypeScript 7 (native `tsc`) no longer exposes the JS compiler API,
  and `typescript-eslint` needs `typescript <6.1`. Revisit when it supports TS 7.
- **Procedural Type VIIC (U 96) with Web Worker PBR textures.** No freely usable licensed GLB was
  available without external login/tooling, so the boat is built deterministically in pure TS
  (`src/rendering/uboat/`) with 4 LODs and 3 PBR materials. A fast 256 px set renders immediately
  while a Web Worker upgrades to 512 / 1024 / 2048 px off the main thread.
- **Shared-wave displaced ocean & surface wake.** A 5-component wave spectrum (`waves.ts`) drives
  both the ocean `ShaderMaterial` vertex displacement and CPU boat buoyancy (heave, pitch, roll),
  plus conforming bow foam and curved stern wake ribbons. The surface stays gently translucent so
  a submerged boat remains readable from the external camera.
- **Offline lighting presets & procedural IBL.** Four Atlantic presets (`day`, `overcast`,
  `sunset`, `night`) update sky, lights, fog, ocean and a 32×32 procedural `RawCubeTexture` so PBR
  metals and wet clear-coat paint reflect the active sky with zero external network assets (AC-06).
  The U-boat clear coat is reserved for a hull still streaming after a dive; everyday wetness is a
  local waterline film (`HullWetnessPlugin`), because a hull-wide gloss read as plastic.
- **Configurable graphics quality profiles.** `low`, `medium` and `high` (`src/rendering/quality.ts`)
  scale texture resolution, LOD hand-over distances, ocean grid subdivisions, wake/detail toggles
  and DPR cap live from the pause menu.
- **Physical dive model, keel-depth reference.** Depth is keel depth (depth-gauge convention) so
  the periscope band matches the model geometry; diving is ballast + buoyancy + hydroplanes with a
  braking-curve planesman, not a timed animation. Tuned against owner duration/pitch targets
  (gameplay values, not historical specifications).
- **Helm always answers.** The boat turns even at very low speed (accessibility aid over realism).
- **Text over colour.** Ordered values carry an `ORD` label; state is never colour-only.
- **Controlled PWA updates.** `registerType: 'prompt'` and a "Reload" toast; never a silent update.
- **Performance guard rails.** DPR capped by quality profile (max 1.5), no real-time shadow maps
  or GPU particle systems, cached procedural geometry/textures, allocation-free render loop.
  Targets are not results until [measured](PERFORMANCE.md).
- **Navigation is a light-sim force model, not interpolation (owner, 2026-12-03).** Engine orders
  set shaft regimes; thrust ∝ rpm², resistance linear + quadratic, first-order Nomoto yaw with
  rudder flow from speed and screw wash. Calibrated from documented `TYPE_VIIC` power and speeds;
  everything else is gameplay tuning in `config.ts`. Rejected: CFD and per-frame speed lerps.
- **Encounters react to domain events, not to each other (owner, 2026-12-01).** Ship loss is
  detected once in `Simulation.step` as a `shipFoundering` gameplay event; scenario encounters
  map events to responders and hand them abstract, imprecise `distressReport` intel through the
  existing FSM pipeline. This keeps merchant and destroyer decoupled, keeps enemies non-omniscient
  and lets missions reuse the same events. Re-offering the report until the FSM takes it up covers
  dwell/cooldown windows without new information; a per-vessel FSM profile with an `ALERT` transit
  hold (`alertTransitMaxS`, default off) lets a distant responder actually reach the datum
  without changing class defaults. Sandbox perception stays off until the report so the destroyer
  is not hostile beforehand.
- **Merchant sinking uses a gameplay countdown with seeded presentation.** Further hits shorten
  `founderS`. The presentation adjusts its pace to clear the waterline near the deadline and
  dev previews use their profile timing. Structural classes use the fixed-tick hull model.
- **Naval VFX: pooled CPU particles, one instanced shader column, foam in the ocean shader.**
  Seven Babylon `ParticleSystem` pools with fixed capacities fed by per-frame spawn queues, one
  thin-instanced `ShaderMaterial` for every water column, and foam/ripples as uniform patches in
  the ocean fragment shader (always on the displaced surface, no decal clipping). No fluid
  simulation or per-particle physics; thrown water lands analytically (ballistic time).
- **File-based naval audio only (owner, 2026-12-04).** All runtime audio synthesis (`navalSynth.ts`,
  Web Audio UI clicks, synthesized `sonar-ping.mp3`) was removed in favour of real free-licence
  `.mp3` recordings; slots awaiting assets (`NAVAL_EXTRA_AUDIO_CUES`, `UI_AUDIO_CUES`,
  `IMPACT_AUDIO_REGISTRY`) remain gracefully silent.
- **Patrol soundtrack streamed, not precached (2026-12-01).** The owner's 17 patrol tracks are
  ≈73 MB at 128 kbps; precaching them would make the PWA install heavy and two exceed Workbox's
  6 MB limit. Music is optional, so offline the patrol plays on with effects only; the menu
  theme and Credits music stay precached. Moods are picked by a pure `MusicDirector` so the
  rules are unit-tested without audio.
- **Dev sandbox compiled out.** Development panels load through a dynamic import inside an
  `import.meta.env.DEV` branch, so production bundles, CSS and the offline precache never contain them.
- **Vitest: 8 workers, 15 s test timeout (2026-12-12).** Heavy NullEngine integration tests take
  ~3 s alone and up to ~5 s in a full run, so the 5 s default failed at random (worse with one
  worker per core, 32 here). 8 workers is the fastest measured; 15 s keeps ~3× margin and still
  catches hangs. Measure before changing either.
- **Known `npm audit` advisories accepted.** Moderate `glob`/`minimatch` advisories come through
  `workbox-build` (build-time only, not shipped); the suggested fix downgrades vite-plugin-pwa.
- **Agent-first docs.** `AGENTS.md` routes each area to one doc, one entry point and its tests;
  `CODEMAP.md` is generated and queried, never read whole; tests run by impact. Goal: an agent
  can review or extend the project while reading as little as possible. Pattern taken from ZEROED.
- **Game in Spanish, English and Catalan (owner, 2026-12-01).** Spanish is the default whatever
  the browser language; the player picks another in Options. Own typed catalogs (`src/i18n/`) instead
  of an i18n library: no new dependency, missing keys fail `typecheck`. Languages switch on the title
  screen only, because a patrol is rebuilt on start anyway. Dev panels stay in English.
- **Sectional ship damage and bounded fracture geometry.** A failed girder can split the hull
  into two bodies. Simulation owns flooding, body poses and seabed contact. Rendering interpolates
  those poses and clips prepared LODs on structural changes. This ties loss and wreck retirement
  to the hull's physical state and keeps geometry construction out of steady-state rendering.
- **Own hull contact solver instead of a physics engine (2026-12-27).** Ships already have authoritative
  navigation, sinking and diving models; an engine would duplicate them and add weight. Convex hull
  sections, a fixed tick and inelastic impulses cover heavy vessels at about 10 µs per tick.
- **Allied boats are players without a player (2026-12-31).** Each one is a full `SubmarineState`
  steered with the same helm commands, so limits and damage cannot drift apart from the player's.
  Enemy systems take a list of boats instead of a second set of rules. Utility scores with seeded
  noise were chosen over a scripted state machine because outcomes must vary and still replay. See
  [allied boats](WOLFPACK_AI.md).
- **One paint atlas for every Type VIIC (2026-12-31).** Liveries are a fragment-shader repaint in
  hull coordinates, not extra texture sets: a 2048 px set per boat would cost four times the memory.
- **Docs and code in English (owner).** Matches the codebase and costs fewer tokens; the brief PDF
  stays in Spanish.
- **No Git yet.** The folder is not a repository; creating one or any remote is the owner's call.
  Tooling (`codemap`, `test:affected`) works without Git.
