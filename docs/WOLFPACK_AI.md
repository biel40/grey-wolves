# Allied boats (Wolfpack)

Four Type VIIC boats fight the Wolfpack battle under their own commanders. This page explains how
the parts fit and why. Tuning lives in `src/simulation/packConfig.ts` (`PACK`, `PACK_RADIO`,
`PACK_ROSTER`), starting stations in `WOLFPACK_CONFIG.pack`.

## Parts

| Part                    | File                     | Knows                                                           |
| ----------------------- | ------------------------ | --------------------------------------------------------------- |
| `Wolfpack`              | `wolfpack.ts`            | Hulls and crews. Moves, arms and damages them, credits sinkings |
| `Captain`               | `packCaptain.ts`         | Its own plot, what it heard, the state of its boat              |
| `Plot`                  | `packPlot.ts`            | Lookouts, hydrophone and plotting errors of one boat            |
| `WolfpackCoordinator`   | `wolfpackCoordinator.ts` | Only received signals. Runs the radio net and headquarters      |
| `Boat`, `applyBoatHarm` | `boats.ts`               | The shared view enemy sensors and weapons have of any boat      |

`Simulation` owns one optional `Wolfpack`. Each tick it feeds it the previous tick, collects the
torpedoes it fires, and lands collisions, shells and depth charges on its hulls. Missions without
a pack skip all of it. `SimulationSnapshot.wolfpack` carries the boats, the player's plot of them,
the signals received on that tick and the tally.

## Rules

- An allied boat is a full `SubmarineState`. A captain only issues helm `Command`s, so physics,
  tube doors, launch interval, reload, twelve bow torpedoes, crush depth and flooding are the
  player's own. Allied boats do not use the deck gun, the flak or the stern tube.
- Every couple of seconds a captain scores patrol, approach, attack, evade, regroup and retreat.
  Temperament, alertness, hull, tubes, contacts and advice weigh in, with a small seeded noise and
  a preference for the present course of action. Helm and firing run between decisions.
- `Plot` is the only door to enemy positions. Sight uses the player's convoy sighting rule. Range,
  course and speed carry a fixed bias per ship that shrinks while it stays in view. Submerged and
  slow, a boat hears nearby escorts and the nearest merchant, roughly. Stale plots are forgotten.
- A shot needs a fresh sighting, a refined enough plot, range and angle, open doors, and no
  friendly boat along the run. A ship seen foundering is never a target. Each salvo has its own aiming
  error. The lane check reads true friendly positions on purpose: it is a safety rule.
- Torpedoes still strike ships only. One that crosses a friendly hull passes through it.
- Danger is what the crew notices: escorts on the plot, pings, splashes, detonations, aircraft
  pointing at the boat, a collision. Each boat evades in its own depth band.

## Radio

A signal needs both antennas near the surface, takes seconds to arrive and may be lost on the
way. Cooldowns apply per boat and kind, and the net carries one signal at a time. Headquarters
gives a silent boat up after a minute or two. It spreads sectors away from the flanks that report trouble
and calls for attack or dispersal. Captains treat that as advice.

The chart shows allied boats only where they last signalled or were last in sight. Routine
position reports update it without a line in the comms log.

## Enemy side

`navalDetection.ts` senses every boat on its own and keeps one contact per boat. Targeting, guns,
depth charges, aircraft, smoke and hull contacts accept any boat id. Events that drive the
player's alarms, camera and sounds (`nearMiss`, `hitTarget`, `distanceToSubM`) describe the player's boat only.

## Loss

A lost hull sinks with the same physics, is reported by headquarters later, and leaves the
simulation once it is deep or settled. A boat that breaks off withdraws and leaves once it is out of everyone's reach.

## Look

`packRenderer.ts` draws them with the player's `Uboat`: shared vertex buffers and textures, one
paint material each. `liveryPlugin.ts` repaints the atlas in hull coordinates (coat, camouflage,
runs, salt, emblem). Schemes are in `liveries.ts`, emblems in one atlas ([ASSETS](ASSETS.md)). Fire,
smoke and bubbles use the pooled ship emitters.

## Tools

- `?uboatstudio&livery=pack` moors the four liveries abreast (or `livery=<boat>`).
- `?pack&skipmenu` starts the battle with the boats around the player.
- Tests: `unit/wolfpackAi`, `integration/wolfpackAllies`, `integration/wolfpackOutcomes`,
  `integration/wolfpackPlaythrough`, `integration/packRendering`.
