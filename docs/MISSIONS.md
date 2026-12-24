# Missions

Single missions launched from the title screen's **Missions** dossier. Values are provisional and
live in config (`HAPPY_TIMES_CONFIG` in `src/simulation/config.ts`); this page names the rules.

## Contract

- `MissionDefinition` (`src/gameplay/missions.ts`): text keys, date, thumbnail, starting boat,
  convoy composition (`NavalGroupComposition`), objectives, sighting range, lighting keyframes and
  reinforcement patrols. `createMissionScenario` turns it into a normal `Scenario` (`mission` set):
  the convoy via `spawnNavalGroup`, patrols as looping G-class destroyers, and one encounter that
  sends the patrols when a convoy merchant founders.
- `MissionRun` (`src/gameplay/missionRun.ts`): session-owned ledger read from simulation
  snapshots only. It credits each merchant once (live `sunk` state or retired wreck), counts
  escorts, torpedo hits and launches, raises notices (`sighted`, `alert`, `support`, `confirmed`,
  `withdraw`, `optional`) and settles one result. It may queue a `triggerEncounter` command.
- Outcomes: `lost` (pressure hull imploded, takes priority); `success` (quota reached, then the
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

## Presentation

- Dossier and debrief: `src/ui/missionViews.ts` + `missions.css` (thumbnail
  `public/assets/missions/rockall.svg`). A single mission opens directly on its briefing.
- In patrol: objective strip beside the comms log (`MissionWatch`), notices in the comms log,
  `withdrawal` music once the quota is met, `victory` on success. The debrief replaces the Game
  Over dossier and offers Retry (same mission) or Missions (back to the dossier).

## Tests

`tests/unit/missions.test.ts` (ledger, outcomes, storage), `tests/integration/happyTimesPlaythrough.test.ts`
(approach on the reports, real torpedoes, withdrawal; a surfaced attacker is lost),
`tests/unit/chartReports.test.ts` (dead reckoning, chart fit) and
`tests/integration/mainMenu.test.ts` (dossier → patrol → debrief → retry → selection).
