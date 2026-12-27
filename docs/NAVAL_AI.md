# Naval AI, detection and target acquisition

Reusable, non-omniscient enemy naval AI in pure TypeScript (`src/simulation/`). Contracts:
[ARCHITECTURE](ARCHITECTURE.md#contracts); current state: [PROJECT_STATE](PROJECT_STATE.md);
artillery details: [NAVAL_ARTILLERY](NAVAL_ARTILLERY.md).

## Pipeline

Every simulation tick runs the naval perception and combat pipeline decoupled from Babylon and
graphics quality:

1. **World stimuli** (`src/simulation/navalStimuli.ts`): maintains lightweight logical smoke plumes
   (`funnel`, `fire`, `damage`, `explosion`) and transient explosion/gunfire flash cues derived
   from ship damage, underway stacks, explosions and gunfire — never from rendered particles.
2. **NavalDetectionSystem** (`src/simulation/navalDetection.ts`): staggers per-vessel sensor
   evaluations (`evalIntervalS`, default 5 Hz) across ships and evaluates:
   - **Visual**: range, horizon/water submersion gate, 3D line-of-sight occlusion against vessels
     and terrain obstacles, exposed submarine part (`fullHull`, `awash`, `conningTower`,
     `periscope`, `none`), lighting preset, weather profile and air fog density. Completely
     submerged boats are never valid visual contacts.
   - **Smoke & world cues**: logical smoke plumes generate **suspicious** contacts only (never
     auto-identifying the submarine); explosions and damaged/sinking vessels produce investigation
     cues.
   - **Acoustic & simulated ASDIC sonar**: abstract hydrophone cues plus strictly ping-gated
     discrete active sonar pings (`AsdicPingEvent` on `SimulationSnapshot.asdicPings`) with organic
     cadence variation, forward cone, thermal layer, escort flow noise, bow/hull structural sensor
     degradation, depth-charge wake masking, consecutive-hit confidence convergence
     (`consecutiveHits`, `ageS`), sonar-aware inter-ping grace (`sonarLostGraceS`), bounded datum
     error, and dedicated spatial ASDIC audio (`src/audio/asdicAudio.ts`, prioritizing licensed
     recordings in `ASDIC_AUDIO_SLOTS` via `preloadSlots` with metallic quartz-transducer fallback
     and interior pressure-hull resonance).
3. **Contact Registry** (`src/simulation/navalContacts.ts`): independent per-vessel contact list
   differentiating `clue`, `suspicious`, `identified`, `hostile` and `lost`. Confidence rises and
   decays gradually; losing sensor contact freezes `lastKnownPositionM` rather than tracking live
   player coordinates. Faction hostility (`assessFactionHostility`) separates allies (`royalNavy`,
   `alliedMerchant`), `neutral` and hostile (`kriegsmarine`).
4. **TargetingSystem** (`src/simulation/targetingSystem.ts`): independent from movement control.
   Filters contacts by hostility, liveness and detectability, distinguishes `'known'` vs
   `'estimated'` position fixes, recommends `'guns'`, `'depthCharges'` or `'none'`, and records
   explicit invalid-target (`TargetInvalidReason`) and weapon fire-block (`WeaponFireBlockReason`)
   diagnostics.
5. **Seven-state destroyer FSM & 8-state ASW tactics** (`src/simulation/vesselFsm.ts`,
   `vesselAi.ts`, `vesselEvents.ts`): `PATROL`, `SUSPICIOUS`, `INVESTIGATING`, `ENGAGING`,
   `REEVALUATING`, `SEARCHING`, `RETURNING_TO_PATROL` (plus `IDLE` and damage interrupts
   `DISABLED`, `SINKING`, `DESTROYED`), paired with the 8-state ASW tactical doctrine
   (`PATROL`, `SEARCH`, `INVESTIGATE`, `TRACKING`, `ATTACK`, `CONTACT_LOST`, `REACQUIRE`,
   `DISENGAGE`, `DISABLED`) with dwell hysteresis, cooldowns, locked attack-run heading
   (`attackRunHeadingDeg`, preventing 180° flips over the datum), heading-order slewing, and
   perception-driven transitions. After completing a depth-charge stick, escorts enter
   `REEVALUATING` / `REACQUIRE` to clear ASDIC wake turbulence before re-engaging or shifting to
   `SEARCHING`. Structural damage feeds in: an immobilized hull goes `DISABLED`, a badly damaged
   one withdraws (`damageWithdraw` / `DISENGAGE`) from fresh threats at its reduced speed
   ([naval damage](NAVAL_DAMAGE.md)). In `ENGAGING`, surface targets drive a broadside standoff
   orbit (`encounterStandoffM` > gun `minRangeM`) while submerged targets drive ASW depth-charge
   runs.
6. **Combat integration** (`src/simulation/navalArtillery.ts`, `depthCharges.ts`):
   - **4.7-inch batteries**: read `ship.targeting.selectedTarget`, require a valid visual/surface
     lock (guns never fire at submerged boats), widen dispersion on `'estimated'` fixes, compute
     world-space impact normals, distinguish direct hull vs external strikes and close water
     near-misses, and reuse existing turret animations, shell ballistics, hull damage and spatial
     audio.
   - **Depth-charge entities**: `stepDepthCharges` deploys independent entities from stern chutes
     and K-gun throwers progressing through `DEPLOYED` → `SUBMERGED` → `ACTIVE` → `DETONATED` →
     `REMOVED` (with `damageApplied` deduplication guard), rendered via pooled thin-instanced
     sculpted WWII Mk VII 3D drums (`DepthChargeRenderer`, integrated with underwater Beer-Lambert
     optics and distance-LOD bubble trails), clamping sink depth above the shared seabed
     (`getSeabedDepthAt`), masking ASDIC briefly after detonations, evaluating continuous C1 radial
     damage curves (`evaluateDepthChargeRadialEffects`: structural hull damage scaled by hull
     integrity, accumulated damage and affected-system wear, tiered localized subsystem faults
     including periscope lockout and flooding stability loss, damped steering/diving physical
     impulses via `blastResponse`, and distant audiovisual shock), and triggering depth-dependent
     volumetric underwater gas globes, Fresnel shockwaves & asymmetric multi-layer water columns
     (`resolveDepthChargeExplosionProfile`), localized multi-crest dispersive ocean wave/foam
     ripples, temporary underwater turbidity/distortion, submerged leak bubbles, restrained HUD
     electrical flicker, accessibility-scalable camera shake (`reducedCameraMotion`) and
     differentiated interior/underwater/surface spatial audio.

## Convoy alerts

A group's alert represents a reported threat. The escort's perception level, individual contact
confidence and selected target remain independent. A launch transient alone supplies an uncertain
incident location. It cannot create a submarine track.

Group planning consumes local sensor reports directly. Damage, foundering and losses queue a
single area for the next planning tick, even if a sighting was broadcast on the impact tick.
The group log retains individual incidents. Available responders enter INVESTIGATING immediately.
SEARCHING persists through a group alert, including after contact loss. Repeated damage extends
the alert up to a cap. Merchants spread the outer columns and vary speed through normal steering.
Happy Times keeps the separate delayed encounter for distant patrols.

With `screenPatrol` set (Wolfpack), escorts weave around their stations and the last
`minScreenEscorts` on the roster hold the screen even while their own sensors track the boat. They
keep targeting and firing from there. The rest may hunt, but beyond `pursuitRadiusM` from the convoy
centre they are recalled until they rejoin. `leaveStragglers` keeps the convoy at its cruising
speed instead of waiting for damaged ships.

Investigation, search and reevaluation increase sampling frequency and speed up recognition of
an exposed hull. Other visual profiles retain their own gain. Group timing, relay and formation
settings live in DEFAULT_NAVAL_GROUP_CONFIG. The development panel shows the group timer, latest
event, transition reason, local awareness, contact confidence and time since observation.

## Configuration and debugging

- **Centralized config**: `DEFAULT_NAVAL_AI_CONFIG` in `src/simulation/navalAiConfig.ts` (weather
  and lighting visibility tables, visual/smoke/explosion/sonar ranges, contact thresholds,
  targeting rules, depth-charge rack/blast parameters, staggered scheduling). Difficulty presets
  remain configurable via `setPerceptionConfig`.
- **Debug mode (off by default)**: append `?aidebug` (or `?combatdebug`) in dev to open the floating
  Naval AI & Combat debug panel (`src/ui/navalAiDebugPanel.ts`, formatter in `src/ui/navalAiDebug.ts`).
  Displays FSM state, selected target, distance, progressive acquisition stage, dynamic hit
  probability and accuracy factor breakdown, cumulative shots/direct hits/water impacts/hit rate,
  submarine damage & fault status, detection channel, confidence, last known position, weapon states,
  invalid target reason, not-firing reasons, state transitions, weather/difficulty switches, 3D sensor
  rings (including ASDIC range), live dispersion ellipse, exact 3D submarine collider wireframes and
  synthetic smoke injection.
