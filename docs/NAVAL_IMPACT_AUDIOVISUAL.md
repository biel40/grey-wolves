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
- **Underwater explosions** (`NavalEffects.spawnUnderwaterExplosion`): independent profile used by
  depth charges and underwater tests — expanding Fresnel pressure-wave distortion shell, multi-size
  rising bubble clouds, dark cavitation turbulence, suspended sediment, shallow-only surface boil,
  and deep low-pass/low-shelf underwater audio (never pyrotechnic surface fireballs).
- **Visual-only submarine structural response** (`src/rendering/uboat/hullImpactResponse.ts`,
  `Uboat.visualRoot`, `CameraRig.addBlastShake`): damped high-frequency steel shudder (`<= 3.2 cm`),
  restrained heavy-mass roll/pitch/heave micro-oscillations, localized periscope/hydroplane rattle
  and profile-aware camera shake (`impact` / `underwater` / `blast`), strictly decoupled from
  simulation navigation and diving poses.
- **Multi-layer spatial impact audio** (`src/audio/impactAudioController.ts` inside `GameAudio`):
  3D `PannerNode` inverse-distance attenuation, air/water speed-of-sound arrival delay (zero delay
  for hull-conducted interior resonance), air absorption + perspective filtering (`aboveWater`,
  `underwater`, `interior`), non-repeating random variant selection, pitch/volume jitter, per-category
  and global voice caps, anti-stacking headroom scaling, and silent graceful no-op when optional
  Phase 2 assets are unregistered or missing.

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

## Development Test Panel (`?impacttest`)

In dev builds (`npm run dev`), open `/?impacttest` (or `/?impactfx`) to mount the dev-only
**Impact VFX / SFX Lab** (`src/ui/impactTestPanel.ts`, stripped from production builds):

- Trigger and immediately repeat: _Light Hull Hit_, _Heavy Hull Hit_, _Deck / Tower Hit_,
  _Water Impact_, _Near-Miss Blast_, and _Underwater Blast_.
- Switch camera inspection presets (_Hull_, _Deck_, _Sea_, _Under_, _Orbit_), change graphics
  quality live, clear preview scars/FX, and inspect loaded vs pending Phase 2 asset categories.
