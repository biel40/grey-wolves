# Navigation overhaul phase 5: helm instruments and waypoint routes

- What: a rudder strip under the compass shows the simulated rudder angle (needle) against the
  rudder order (brass marker); a helm row in the status panel shows whether the boat is on an
  ordered course, under direct rudder or following a route leg. The chart's waypoints now form
  a route the simulation follows: "Follow route" engages or cancels it, the chart draws the
  legs still to run and shows next waypoint, bearing, range, distance to go and ETA at the
  present speed. Each tick the route pilot only orders the course to the active waypoint; the
  helmsman, rudders, inertia and turning circle do the rest. A waypoint counts inside
  `arrivalRadiusM`, kept at least the turning radius so a point close abeam is not circled. A
  captain's course or rudder order cancels the route and cancelling holds the present course;
  resuming continues the same leg; editing keeps it engaged. The crew reports route engaged,
  waypoint reached, route complete or cancelled instead of a stream of course orders.
- Why: owner's navigation overhaul brief, phase 5 of 6 (sections 15–16).
- Where: `src/simulation/route.ts` (new), `navigation.ts` (`setRoute`, `followRoute`,
  `stepRoute` in `stepSubmarine`), `types.ts`, `config.ts` (`route`); `src/ui/instruments.ts`
  (rudder strip, `rudderDisplayUnits`, `formatRudder`), `hud.ts`, `submarineStatusHud.ts` (helm
  row), `chartStation.ts` (route, follow toggle, ETA), `reports.ts` (route reports),
  `naval.css`; `instr.rudder*`, `hud.helm.*`, `report.route*`, `chart.follow*`, `chart.route*`
  keys in es/en/ca.
- Verified: `npm run check` (70 files, 595 tests) and `npm run build` pass. New tests: route
  pilot (ordering, advancing, completion, ETA, sanitizing, arrival radius ≥ turning radius),
  following three waypoints with no position jumps and yaw within the turning limits, no turn at
  rest, cancel/resume/edit, route reports, rudder readout, and the chart → simulation → HUD path
  through the real UI.
- Learned: the word `navigator` in `src/simulation` trips the architecture test (browser global),
  hence "route pilot"; "autopilot" already names the heading-hold controller. happy-dom gives SVG
  no `clientWidth`, so chart pointer tests must size the SVG. The browser pane gave no animation
  frames: the instruments' look needs the owner's check in a visible browser.
