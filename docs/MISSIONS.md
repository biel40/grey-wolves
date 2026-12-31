# Missions

Single missions launched from the title screen's **Missions** dossier. Values are provisional and
live in config (`HAPPY_TIMES_CONFIG` and `WOLFPACK_CONFIG` in `src/simulation/config.ts`); this
page names the rules.

## Naval training

The title screen opens a separate daylight course. Each phase starts with a fresh surfaced
boat. Only gunnery has a practice merchant and only survival has a forgiving AI destroyer.
The school follows actual station, camera, menu and simulation changes. Reloading is automatic.
The panel offers skip, replay, phase selection, course restart and a persistent hint toggle.
Local storage records the next exercise and each completed order. Re-entry repeats setup orders
needed on a fresh boat. After the last watch, skipped orders remain available for review.
Replaying preserves credit across watches. Restarting the course clears it.
The panel is a written order: watch, order number, instruction, keys. It folds into a one-line
strip over the chart, weapons, hydrophone, damage and help panels. The order shows live keel
depth, mast or shutter travel, or reload time during the corresponding exercises.
The controls guide (`controlsGuide.ts`, shared by `F1` and both menus) is a manual with six
chapters that separates keys from on-screen controls. Touch devices list only the latter.
Search matches chapter names, controls and descriptions across chapters regardless of accents.
It uses active bindings, station definitions, dive presets and the touch helm.

## Contract

- `MissionDefinition` (`src/gameplay/missions.ts`): text keys, date, thumbnail, starting boat,
  convoy composition (`NavalGroupComposition`), objectives, sighting range, lighting keyframes and
  reinforcement patrols. `createMissionScenario` turns it into a normal `Scenario` (`mission` set):
  the convoy via `spawnNavalGroup`, patrols as looping G-class destroyers, and one encounter that
  sends the patrols when a convoy merchant founders. Reinforcements, start time, own group tuning,
  perception and the `atlanticNight` look are optional.
- `MissionRun` (`src/gameplay/missionRun.ts`): session-owned ledger read from simulation
  snapshots only. It credits each merchant once (live `sunk` state or retired wreck), counts
  escorts, torpedo hits and launches, raises notices (`sighted`, `alert`, `support`, `confirmed`,
  `withdraw`, `optional`) and settles one result. It may queue a `triggerEncounter` command.
- Objectives come in two shapes: a convoy-wide tonnage quota (Happy Times) or a merchant count with
  individual credit (Wolfpack). Individual credit needs a recorded hit by the player: torpedoes
  and impacts carry `ownerId`, shells their firing ship.
- Outcomes of a tonnage mission: `lost` (pressure hull imploded, takes priority); `success` (quota reached, then the
  boat is `withdrawWestM` west of where it stood, or of x = 0 if further east); `impossible`
  (sunk plus still reachable tonnage falls below the quota; with no torpedoes left, no usable
  deck gun — no shells or gun disabled — and nothing in flight, only merchants already flooding,
  burning or heavily damaged count as reachable).
- Best result per mission: `localStorage` key `grey-wolves.missions.v1.<id>`; a success always
  beats a failure, then more tonnage, then less time. Corrupt or denied storage is ignored.

## Happy Times (Rockall, 16 March 1941)

- The Type VIIC starts surfaced about 7.2 km (3.9 nm) north-west of convoy HX 114 (ten merchants,
  54,000 GRT, three columns, northbound, screened by two British destroyers: G-class `HMS Griffin`
  on the starboard bow and 1941 Tribal-class `HMS Cossack` on the port quarter), out of sight and
  ahead of its track (`start`). Quota: 25,000 GRT, then withdraw west (270°).
- BdU radio contact reports (`contactReports`: at start, then every `intervalS` until sighted)
  give a grid-rounded position, course and speed. The comms log adds bearing and range; the chart
  pencils each fix plus a dead-reckoned estimate and zooms out once to show it.
- Two destroyers patrol 5–6 km east. They are called by the first foundering merchant, or by
  radio at `callAtS` if the convoy is untouched, and arrive at the convoy's reported position.
- Light runs from sunset into night (`lighting` keyframes), blended each simulated second: the
  sun sinks and reddens along its bearing, a dark twilight follows, then the moon and stars fade
  in (`TWILIGHT`, `nightSkyWeight` in `src/rendering`). The same blend drives enemy perception. The pause menu hides the lighting choice in missions.

## Wolfpack

North Atlantic, 16 October 1941, 23:15.

- Fictional merger of HX 154 and SC 48: 42 merchants in seven columns of six and eight escorts,
  heading east-north-east at 8 knots. `wolfpackConvoy` (`src/gameplay/wolfpack.ts`) turns the
  row manifest into fixed slots, so a loss never reshuffles the rest. Tankers and troopships keep
  to the inner columns.
- The boat starts surfaced at 5 knots, 5–6 km from the nearest merchant and ahead of the port
  flank. The chart only has the rounded radio fix. The HUD names a ship inside `sightingRangeM`.
- Four allied boats attack on their own ([allied boats](WOLFPACK_AI.md)). Their sinkings do not count for
  the player and close the debrief as the rest of the pack.
- Primary orders: locate the convoy, sink `merchantCount` ships, then break contact. Success needs
  all three at once: `withdrawM` from where the quota was met, `exitRadiusM` from the convoy
  centre and `clearTimeS` without any escort holding the boat.
- Secondary orders, shown in the debrief: a tanker, more than `exceedGrt`, no critical damage at
  any moment.
- Half of the screen never leaves the convoy, and hunters are recalled when they stray
  ([escort reserve](NAVAL_AI.md#convoy-alerts)). Stragglers are left behind.
- Clocks show ship's time and wrap at midnight. Durations stay elapsed.
- `atlanticNight` (`lighting.ts`) gives this mission a smaller moon, sky haze, broken reflections, a
  larger sea and blacked-out ships without navigation lights. The other missions keep their look.
- Convoy ships are shared silhouettes (`convoyLod.ts`) until they come into range, which grows with
  optical zoom. Full models then load nearest first, one per frame. A damaged ship gets it at once.
- Stand-in models: the Flower corvettes use the G-class hull, sensors and weapons with their own
  silhouette at range. Troopships, the rescue ship and heavy freighters are the standard freighter
  with other deck loads. Dedicated models are pending for all of them.

## Maritime aviation

Free patrol uses a seeded North Atlantic schedule. Region, year, weather, local daylight and
remaining aircraft on station govern encounters. Quiet stretches are expected. Wolfpack begins
with a Condor scouting the convoy's planned track. British patrols cover moving shipping. Sorties
become more frequent over the watch. Dawn uses the mission clock and falls well beyond a typical
playthrough. This is a fictional encounter schedule, not a reconstruction of actual sorties.

- `aviationConfig.ts` defines profiles, time on station, sensor years and mission settings. Sensor
  fits are gameplay approximations. `aviationSensors.ts` combines the naval exposure and smoke
  model with visibility, weather, sea clutter and forward coverage. Deep boats give no return.
- `aviation.ts` steers by bank, slews climb and speed, investigates, confirms, attacks and searches
  around a decaying fix. A committed run can miss. Diving before release can break the run.
  The deck gun and [tower Flak](NAVAL_ARTILLERY.md#flak) can hit aircraft. Engine loss forces withdrawal,
  severe damage causes a crash. Underwater hits use the normal blast and flooding rules.
- `aviationRadio.ts` sends uncertain positions to escorts. They must establish their own track.
  Condor reports feed the chart and convoy navigation. The
  allied boats of the pack hear them too.
- Only recent lookout or radio fixes draw aircraft symbols. Bridge warnings are advisory. The
  captain orders the dive. Engine loops follow the camera, with underwater filtering.
- Model scale references for the [Sunderland](https://www.uboat.net/allies/aircraft/sunderland.htm),
  [Hudson](https://airpages.ru/eng/us/hudson.shtml), [Catalina](https://aviationmuseumwa.org.au/aircraft-collection/consolidated-pby-catalina/)
  and [Condor](https://uboat.net/technical/fw200.htm). Original meshes and audio credits are in
  the [asset register](ASSETS.md).

## Presentation

- Dossier and debrief: `src/ui/missionViews.ts` + `missions.css` (thumbnail
  `public/assets/missions/`), one tab per mission.
- In patrol: objective strip beside the comms log (`MissionWatch`), notices in the comms log,
  `withdrawal` music once the quota is met, `victory` on success. The debrief replaces the Game
  Over dossier and offers Retry (same mission) or Missions (back to the dossier).

## Tests

`tests/unit/missions.test.ts` (ledger, outcomes, storage), `tests/integration/happyTimesPlaythrough.test.ts`
(approach on the reports, real torpedoes, withdrawal; a surfaced attacker is lost),
`tests/unit/chartReports.test.ts` (dead reckoning, chart fit) and
`tests/integration/mainMenu.test.ts` (dossier → patrol → debrief → retry → selection).
Wolfpack: `tests/unit/wolfpack.test.ts` (manifest, screen, credit, secondary orders),
`tests/integration/wolfpackPlaythrough.test.ts` (two real sinkings and escape) and
`tests/integration/convoyDetail.test.ts` (model streaming). Allied boats: see their
[page](WOLFPACK_AI.md#tools).
