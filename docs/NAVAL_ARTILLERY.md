# Naval artillery

Observable behaviour of the reusable naval artillery system and the Type VIIC 8.8 cm SK C/35 deck
gun. Contracts: [ARCHITECTURE](ARCHITECTURE.md#contracts); current state:
[PROJECT_STATE](PROJECT_STATE.md).

## Reusable architecture

- **ArtilleryMount** (`src/simulation/artilleryMount.ts`, `DEFAULT_DECK_GUN_CONFIG`): deterministic
  9-state mount FSM (`INACTIVE`, `DEPLOYING`, `READY`, `FIRING`, `RELOADING`, `STOWING`,
  `UNAVAILABLE`, `DAMAGED`, `DESTROYED`), ammunition tracking, reload cycle timing, finite traverse
  and elevation slewing, structural self-obstruction interlocks, surface-only operational limits
  and exact Babylon-matching 3D platform-to-world muzzle transforms.
- **ArtilleryProjectileSystem** (`src/simulation/artilleryProjectiles.ts`,
  `DEFAULT_PROJECTILE_CONFIG`): sub-stepped RK2 ballistic physics with gravity, quadratic
  aerodynamic drag and wind drift; continuous swept segment collision against the dynamic ocean
  wave surface (`src/simulation/waves.ts`), 3D ship hulls/superstructures and surfaced submarines.
- **ArtilleryImpactResolver** (`src/simulation/artilleryImpacts.ts`,
  `DEFAULT_ARTILLERY_IMPACT_CONFIG`): classifies 3D ship hits into six zones (`waterline`,
  `machinery`, `deck`, `superstructure`, `bow`, `stern`) driving progressive flooding, list,
  sinkage, propulsion loss, localized fires and eventual foundering — clearly distinct from
  torpedoes.
- **DeckGunStation** (`src/rendering/deckGunCamera.ts`, `src/ui/deckGunHud.ts`,
  `src/ui/stations.ts`): `F10` / `U` station with gunner view (1×) and elevating optical sight
  (2.5× / 5×, right-click / `Tab`), mouse/arrow aiming, `Left-Click` / `Space` firing, and
  essential telemetry (ammo, state, reload bar, azimuth/elevation, condition, block reason).
  Auto-vacates when diving is ordered or the mount is destroyed.
  - Aiming: the view follows the _ordered_ lay at once; an orange marker shows where the barrel
    actually points while it slews and disappears once laid. The first click captures the mouse
    (pointer lock; `Esc` releases), then clicks fire. Without capture (touch, lock refused),
    dragging aims and only a still click fires; a drag never fires and a click during pause is
    dropped. Mouse sensitivity scales with 1/magnification.
  - Optical sight: near clip beyond the muzzle so the gun never blocks the glass; 1° deflection
    ticks and range stadia (hm) calibrated from the shell ballistics
    (`flatFireSuperelevationDeg`): lay the mark for the target's range on its waterline.
- **ArtilleryEffects, ArtilleryAudioController & Profiles** (`src/core/navalArtilleryProfiles.ts`,
  `src/rendering/naval/artilleryFx.ts`, `src/audio/artilleryAudioController.ts`,
  `src/audio/listenerCoherence.ts`): unified per-class/per-caliber configurable profiles
  (G-class 4.7″, Tribal-class 4.7″ twin & 4″ HA/LA twin, Type VIIC 8.8 cm) sharing one pooled
  pipeline with zero class-specific duplication:
  - **5-layer spatial audio (zero runtime synthesis)**: `crack`, `mainBlast`, `lowEnd`,
    `mechanical`, and open-sea `distantTail` routed through a dedicated sub-bus with real-time
    surface/periscope/interior/submerged filtering, inverse-distance attenuation, progressive
    high-frequency air absorption, configurable speed-of-sound arrival delay, non-repeating
    variant selection, priority-based salvo voice eviction, salvo anti-clipping compression and
    pause/resume continuity. Nineteen CC0 recordings in
    `public/assets/audio/sfx/artillery/` feed the layers; other local clips are the load-failure fallback ([ASSETS](ASSETS.md)).
  - **Crew-coherent listening (`listenerCoherence.ts`)**: surface, periscope (directional optic
    with wave exposure blend), interior pressure-hull and submerged perception stay coherent across
    cameras; Free Roam never arbitrarily alters the crew's acoustic immersion, distance or delay.
  - **Multi-layer organic muzzle flashes (80–150 ms)**: 3-plane 4-variant turbulent directional
    flame plume aligned to the real barrel axis, asymmetric incandescent white-yellow throat core,
    lateral muzzle blast shock collar, hot gas transition puffs and short-lived incandescent sparks
    with distance LOD.
  - **Volumetric detached combustion smoke**: world-space 2×2 cauliflower cordite smoke inheriting
    moving-ship momentum, decelerating via aerodynamic drag, drifting downwind with buoyancy,
    adapting to day/dusk/night lighting and throttling accumulation during multi-destroyer salvos.
  - **Dynamic local lighting & water flash**: up to 2 prewarmed pooled `PointLight`s (`1` on low
    quality, `2` on medium/high; `maxSimultaneousLights = 6` on vessel PBR materials) illuminating
    the turret, deck, nearby superstructure and metallic fittings plus `uArtilleryFlash[2]`
    localized wave-facet reflections in `ocean.ts`.
  - **Independent 4-stage hydro-pneumatic recoil**: detonation → rapid kick → hydraulic arrest
    damping → smooth run-out along each barrel's local longitudinal axis; Tribal-class twin turrets
    track per-barrel fire timestamps (`barrelLastFiredAtS`) so both barrels recoil independently.

## Submarine wave coupling

`src/simulation/waves.ts` shares the North Atlantic wave spectrum and deterministic submarine wave
buoyancy (`SubmarineState.seaMotion`) with `Uboat.update()`, so the 3D barrel, gunner sight,
camera and ballistic muzzle inherit roll, pitch, heave and heading identically without double
transforms.

## Enemy naval batteries

Enemy ship batteries (`src/simulation/navalArtillery.ts`, `src/simulation/combatAccuracy.ts`,
`src/simulation/submarineDamage.ts`; `DEFAULT_NAVAL_ARTILLERY_CONFIG`,
`DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG`, `DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG`,
`VesselClassConfig.artillery`; G-class mounts A, B, X, Y) remain active during hostile engagements:

- Guns lay on `TargetingSystem`'s selected target (`ship.targeting.selectedTarget`) when a valid
  visual/surface lock exists inside blind-arc sectors, with finite traverse/elevation and staggered
  reloads. Shells use the shared 3D RK2 ballistic physics (`solveBallisticAim`,
  `stepBallisticProjectiles`) and continuous swept 3D collisions against the Type VIIC hull and
  conning tower (`getSubmarineColliderBoxes`) and dynamic ocean waves.
- Progressive target acquisition (`NONE` → `INITIAL_CONTACT` → `BRACKETING` → `TRACKING` → `LOCKED`)
  refines rangefinding and smoothed velocity lead over sustained visual contact and degrades
  progressively on contact loss or aggressive submarine manoeuvres.
- Dynamic Gaussian angular dispersion depends on distance, acquisition stage, visibility/weather,
  sea state, submarine motion/diving, destroyer operational condition, surface exposure time and
  difficulty — lethal at close surfaced range without guaranteed hits or artificial homing.
- Direct hits on the surfaced submarine cause persistent hull integrity loss, localized flooding
  and pressure-scaled breaches, engine/steering/diving/periscope faults, topside fires/smoke
  (quenched upon diving), persistent 3D hull scars (`SubmarineDamageEffects`) and crew reports
  (`es`/`en`/`ca`). Submerged boats are never fired upon or struck by shells.
- Dev (`?encounter`, `?aidebug` / `?combatdebug`): guns engage/hold/auto, test shot, exact hit test,
  mount knock-out/repair, combat accuracy breakdown, acquisition stage, hit-rate stats, 3D
  submarine collider wireframes and live dispersion ellipse.
