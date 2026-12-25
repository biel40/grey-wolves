# Naval Impact Audiovisual System

Redesigned multi-phase naval impact VFX, submarine structural response, underwater explosions and
multi-layer spatial impact audio inspired by _Silent Hunter III/IV_ and _UBOAT_.

## Architecture

- **Centralized registry & reusable profiles** (`src/core/navalImpactRegistry.ts`, pure TS):
  defines 7 independent audio categories, 5 visual texture categories, performance pool budgets
  (`IMPACT_PERFORMANCE_CONFIG`), and 7 reusable vessel-agnostic impact profiles
  (`shell-hull-light`, `shell-hull-heavy`, `shell-deck`, `shell-water`, `near-miss-water`,
  `torpedo-hull`, `underwater-explosion`) plus `classifyShellImpact` and `pickNonRepeatingIndex`.
- **Direct surface impacts** (`src/rendering/naval/impactEffects.ts` inside `NavalEffects`,
  driven by `ArtilleryEffects`):
  - _Phase 1 (Impact)_: localized 3D crossed burst flash at exact collision point, dedicated pooled
    dynamic `PointLight` illuminating hull plating, directional velocity-stretched molten steel
    sparks (`BILLBOARDMODE_STRETCHED`), and pooled 3D tumbling steel shards (1 thin-instanced draw
    call, gravity + secondary water splashes).
  - _Phase 2 (Expansion)_: severity-scaled irregular blast fireball (`flameAtlas`) and dark
    charcoal/black turbulent smoke (`blastSmokeAtlas`) rising thermally and drifting with wind.
  - _Phase 3 (Residual damage)_: `SubmarineDamageEffects` (`src/rendering/uboat/submarineDamageFx.ts`)
    projects contoured normal-aligned scorch decals and jagged buckled breach plates onto the exact
    Type VIIC hull/casing/conning tower skin (`projectScarToUboatSurface`), parented to
    `uboat.visualRoot` so marks stay locked through navigation, turning, diving and surfacing.
- **3D volumetric water impacts** (`NavalEffects.spawnWaterColumn`): replaces legacy floating white
  billboard puffs with GPU thin-instanced `WaterPlumes` columns (`CORE`, `DOME`, branching `JET`s,
  collapsing `CURTAIN`), multi-size ragged ballistic droplets (`sprayAtlas`), secondary landing
  splashes and ocean shader crater displacement, ripples and lingering foam locked to live wave
  height (`sampleWaveHeight`).
- **Underwater explosions** (`NavalEffects.spawnUnderwaterExplosion`, `ImpactEffects`,
  `underwaterGasAtlas`): independent profile with hydrostatic-pulsating 3-octave cauliflower
  gas-bubble domes (`impactUwGasGlobes`, cyan-turquoise subsurface scatter + cavitation halo, zero
  persistent fireballs or terrestrial smoke), dual-front Fresnel shock shells, multi-size radial
  bubbles, sustained rising crown bubble column, fine micro-bubble veil, dedicated suspended
  particulate system (`impactUwSediment`), world-space submarine hull cavitation wash
  (`spawnHullBlastTurbulence`), and world-anchored screen-projected pressure refraction + localized
  temporary turbidity in `UnderwaterAtmospherePass` (4-slot volume pool in `GameRenderer`).
- **Submarine hydrodynamic blast response & recovery** (`src/simulation/blastHydrodynamics.ts`,
  `SubmarineState.blastDynamics`, tuned in `DEFAULT_DEPTH_CHARGE_CONFIG.blastResponse`): pure-TS,
  FPS-independent substepped (`1/60 s`) directional 3D impulse model separated from player helm
  and propulsion — 3D surge/sway/heave displacement (never teleported back), underdamped heavy-mass
  roll/pitch/buoyant-heave oscillations, hydrodynamic yaw drift, soft asymptotic saturation for
  consecutive salvos, temporary automatic heading/depth autopilot suppression, and a 5-stage
  recovery lifecycle (`impact` → `displaced` → `oscillating` → `recovering` → `idle`).
- **Perspective-differentiated camera & HUD reactions** (`CameraRig`, `PeriscopeOpticsPass`,
  `PeriscopeOpticsView`, `Hud`): External cameras receive a brief proximity thump so the boat's
  multi-second 3D motion stays prominent; Free Roam stays an isolated world observer; Periscope
  exhibits optical prism tremor, magnification-attenuated mast sway & horizon tilt; interior
  stations and instruments experience structural vibration, electrical lighting flicker and
  temporary dial disturbance.
- **Visual-only submarine steel shudder** (`src/rendering/uboat/hullImpactResponse.ts`,
  `Uboat.visualRoot`): damped high-frequency steel ringing (`<= 3.2 cm`) and localized fittings
  rattle layered cleanly on top of the authoritative simulated pose.
- **Multi-layer spatial impact audio** (`src/audio/impactAudioController.ts`, `GameAudio`):
  16 independent audio categories with 3D `PannerNode` inverse-distance attenuation, air/water
  arrival delay (instantaneous hull-conducted sub-bass & steel resonance inside interior views),
  perspective shaping (`aboveWater`, `underwater`, `interior`), non-repeating variant selection,
  voice caps, anti-stacking headroom scaling, and silent graceful no-op for pending Phase 2 slots
  (`component-vibration`, `water-ingress`, `electrical-fault`, `depth-charge-drop`,
  `underwater-bubble-collapse`, `interior-hull-reverb`).

## Phase 2 Asset Directory Structure

Place external Phase 2 recordings and textures locally under `public/assets/` (never remote URLs;
record origin, author and licence in [ASSETS](ASSETS.md) before committing):

```text
public/assets/
├── audio/sfx/impacts/
│   ├── hull-impact/           # Main hull blast body (.wav, .ogg, .mp3)
│   ├── metal-impact/          # Steel plate impact / kinetic crunch
│   ├── structural-resonance/  # Pressure-hull ringing & deep steel groans
│   ├── component-vibration/   # Interior valves, gauges & bulkheads rattling
│   ├── metal-debris/          # Shrapnel clatter & falling steel plating
│   ├── water-impact/          # Water column eruption, splash & curtain fall
│   └── underwater-explosion/  # Deep hydrostatic detonation & cavitation pulse
└── textures/impacts/
    ├── impact-flash/          # Blast flash sprite/atlas (.png, .webp, .ktx2)
    ├── explosion-smoke/       # Irregular dark smoke atlas (2x2 recommended)
    ├── metal-sparks/          # Directional spark streak texture
    ├── water-splash/          # Ragged water droplet / spray clump atlas (2x2)
    └── hull-damage/           # Radial hull scorch / torn steel breach decal
```

## Registering New Sounds and Textures

Edit only `src/core/navalImpactRegistry.ts` — no changes to VFX or audio logic are required:

1. **Audio variants**: add paths relative to `public/assets/audio/` to
   `IMPACT_AUDIO_REGISTRY[<category>].variants` (supports `.wav`, `.ogg`, `.mp3`). Multiple entries
   automatically enable non-repeating random selection. Tune `volume`, `volumeVariation`,
   `pitchRange`, `refDistanceM`, `maxConcurrent` and `perspective` in the same entry.
2. **Visual textures**: add paths relative to `public/assets/textures/` to
   `IMPACT_TEXTURE_REGISTRY[<category>].textures` (supports `.png`, `.webp`, `.jpg`, `.ktx2`).
   `ImpactTextureLoader` swaps them in automatically when present and retains the procedural atlas
   silently if absent.
3. **Profile tuning**: adjust durations, particle counts, light range, water column dimensions,
   hull/camera shock impulses and layer delays in `IMPACT_PROFILES`.

## Development Test Panel (`?impacttest` / `?blasttest`)

In dev builds (`npm run dev`), open `/?impacttest` (or `/?blasttest`, `/?underwatertest`,
`/?impactfx`) to mount the dev-only **Impact & Blast Lab** (`src/ui/impactTestPanel.ts`, stripped
from production builds):

- Trigger direct/surface archetypes (_Light/Heavy Hull_, _Deck/Tower_, _Water_, _Near-Miss_,
  _Underwater Blast_) or live simulation depth-charge detonations by intensity (`0.55×–2.0×`),
  stand-off distance (`12–58 m`), direction (`Bow`, `StbdBow`, `Stbd`, `Port`, `Stern`, `Above`,
  `Below`), depth (`18 / 42 / 85 m`) and consecutive salvos (`3× Rapid`, `5× Stick`).
- Switch submarine state (_Stop 0 kn_, _Ahead 1/3_, _Ahead Full_, _Peri 13 m_, _Dive 32 m_,
  _Repair All_), camera perspectives (_Orbit_, _Chase_, _Free_, _Periscope_, _Bridge_, _Interior_)
  and graphics quality live while monitoring real-time displacement, rotation, impulse, autopilot
  suppression, damage, recovery phase and audio slot status (also surfaced in `?debug` & `?aidebug`).
