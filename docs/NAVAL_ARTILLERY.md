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
- **ArtilleryEffects & ArtilleryAudio** (`src/rendering/naval/artilleryFx.ts`,
  `src/audio/artilleryAudio.ts`): hydraulic barrel recoil (`deckGunRecoil`), removable stowed
  tampion, muzzle flash, temporary light, wind-drifting cordite smoke, ballistic tracers, wave-locked
  water columns/splashes/foam, localized ship shell scars/fires, and layered spatial audio from
  verified local recordings (fire, breech open/lock reload, deploy, dry click, splash, hull/super
  hits) with distance attenuation, air absorption and speed-of-sound delay.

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
