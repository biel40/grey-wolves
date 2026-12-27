# Hull collisions

Every vessel is a heavy body with a real volume: boats, surface ships, foundering hulls and wrecks
until they are retired. `Simulation.step` runs `NavalCollisionSystem` once per fixed tick, after all
vessels have moved and before weapons. There is no physics engine.

| Responsibility         | File (`src/simulation/` unless noted)                        |
| ---------------------- | ------------------------------------------------------------ |
| Per-class data, tuning | `collisionConfig.ts`                                         |
| Volumes, contact test  | `collisionShapes.ts`                                         |
| Physical response      | `collisionDynamics.ts`                                       |
| Damage                 | `collisionDamage.ts`                                         |
| Broad phase            | `fleetIndex.ts` (shared with avoidance)                      |
| Orchestration, events  | `navalCollisions.ts`                                         |
| Avoidance              | `formationSteering.ts` (`computeAvoidance`, `stepAvoidance`) |
| Sound, effects, shake  | `src/rendering/naval/collisionFeedback.ts`, `src/audio/`     |

## Volumes

- A hull is lofted from cross-sections (`stations`: deck, widest point, keel). Each pair of sections
  is one convex volume, so bows and sterns taper. Conning tower and bridge are separate `blocks`.
- They follow position, heading, depth, trim, heel, list and the sinking pose. A broken ship is cut
  at its failed joint and each half collides on its own.
- There is no safe depth: clearance comes from both hulls. The tower top is 9.6 m above the keel, so
  a level boat clears a freighter (7.2 m draught) below about 17 m of keel depth.
- Swell is left out, because it moves neighbouring hulls alike.

## Contact

1. `FleetIndex` sorts circles along X and returns nearby pairs only.
2. Pairs are swept in steps of at most `maxSweepStepM`, so no step size tunnels.
3. The separating axis test gives direction, depth and contact point.
4. The response uses a different mass along, across and vertically (entrained water), yaw and trim
   inertia, and friction. It never bounces. Plating yields for `crushPhaseS` after a blow (at most
   `crushDepthM`), then the contact is rigid: engines push the other hull but cannot enter it.
5. A ship's own way can only drop in a contact. The push it receives is `contactMotion`: drift, swing
   and transient tilt that water damps out.

An intact ship cannot be lifted by a boat. A sinking hull can be held up or press a boat down. A
wreck on the seabed does not move.

## Damage

Load = absorbed energy / (`toughnessMJ` x zone strength). The weaker hull absorbs more.

| Severity | Load  | Surface ship                       | Boat                                   |
| -------- | ----- | ---------------------------------- | -------------------------------------- |
| light    | < .02 | none                               | trace of hull integrity                |
| moderate | .02   | section integrity, its equipment   | hull and subsystems of the struck zone |
| severe   | .2    | plus a leak below the waterline    | plus flooding and a persistent leak    |
| critical | 1     | plus girder damage, possible break | usually lost (`collision` cause)       |

- Boat zones: bow (tubes, hydrophones, planes), stern (rudders, screws), keel, midships, tower
  (periscopes).
- A pair produces one blow per contact. Another needs `repeatImpactSpeedMps` after the cooldown.
  Scraping is reported once per second and its total wear is capped.
- Collisions start no fire, use no torpedo effect and do not raise `hitCount`: no convoy alert and
  no individual kill credit.

| Class     | Displacement | Toughness |
| --------- | ------------ | --------- |
| VIIC      | 769 t        | 14 MJ     |
| Freighter | 11,000 t     | 120 MJ    |
| G-class   | 1,880 t      | 55 MJ     |
| Tribal    | 2,520 t      | 68 MJ     |

Freighter mass scales with each ship's tonnage. Toughness and all response values are provisional.

## Avoidance

- Ships predict the closest approach over a horizon that grows with their turning time (45–90 s) and
  give more room to disabled ships.
- The watch needs `reactionS`; helm and engine orders then change at a bounded rate, and the chosen
  side is kept. Close aboard, an ordered course that leads into the other hull is bent away.
- Near contact, engines go almost to stop. Ships can still collide, above all destroyers hunting
  inside the convoy.
- Merchants avoid a surfaced boat within `boatSightingM`. Escorts do not: they may ram.

## Player feedback

The boat's course is projected in 3D (`collisionWarning`, 12 s). The warning and any contact are
reported by the crew and set time compression back to ×1. Compression only runs more fixed ticks, so
contacts are the same at any rate.

Sounds reuse licensed steel recordings slowed down (`COLLISION_AUDIO_LAYERS`). To replace them with
real ones, register the file ([ASSETS](ASSETS.md)) and set `hullCollision` / `hullScrape` in
`NAVAL_EXTRA_AUDIO_CUES`.

## Debug

`?colliders` draws volumes, contacts with normals and blows by severity (green, yellow, orange,
red). `?colliders=ram` loads a range with a boat ramming a freighter and two freighters crossing.

## Limits

- Allied U-boats do not exist in the game yet. The boat profile works for any vessel id at the
  physics level (tested boat against boat), but their AI and missions are pending.
- Raised periscopes and masts have no volume. Hull damage has no dent geometry.
- Each pair resolves one representative contact point per tick.
- `flower` corvettes and other stand-ins collide as the class whose model they use.

## New class

Add an entry to `SHIP_COLLISION_PROFILES` (the build fails without it). `collisionShapes.test.ts`
checks it against the registered hull dimensions.
