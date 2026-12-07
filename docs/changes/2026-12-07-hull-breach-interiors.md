# Torn hull openings and exposed ship interiors

- What: torpedo (and merchant shell) hits now cut real, persistent openings into the merchant
  hull sections, as they already did on the destroyer. Openings have an irregular outline,
  visible plate thickness, inward petals and jagged teeth. Both classes get simplified
  per-compartment interiors. The merchant has holds with crates, drums and sacks, Scotch boilers,
  an engine room, steering gear and stores. The destroyer has turbines, water-tube boilers, a
  magazine, accommodation with corridors and cabins, and stores. They appear only where an opening,
  fracture or blown hatch exposes them. Flooded breaches vent air bubbles.
- Why: owner request (SH3/SH4/UBOAT-style structural destruction instead of overlay decals).
- Where: `shipInteriors.ts` (pure geometry), `shipInteriorView.ts`, `hullFracture.ts`
  (`HULL_BREACH_STYLE`, `mergeMeshData`), `merchantShip.ts` (`MERCHANT_OPENINGS`),
  `destroyerShip.ts`, class specs in `merchantGeometry.ts` / `destroyerGeometry.ts`,
  `navalEffects.ts` (bubbles at submerged damage points). Removed the merchant overlay breach
  cavity, the fake hatch well and the fracture-cap back wall that would hide the interiors.
- Verified: `npm run typecheck`, `npm run lint` (warnings only), `npm run build` OK; new
  `unit/shipInteriors` and `integration/shipInteriors` pass. In the full suite, 770–772 of 773
  passed. 1–3 integration tests (`gameSession` AC-03, `deckGun`, `torpedoDepthRestriction`)
  hit the 5 s timeout under parallel load only. They pass alone with the same timing before and
  after this change. `format:check` stops on the pre-existing
  `2026-12-05-owner-impact-alarm-audio.md`. Browser: `?navalfx` salvo shows the openings
  above and below water with the hold structure behind; no console errors.
- Pending owner review: art quality up close, real-device frame cost, and the destroyer's
  break-in-two interiors in the browser.
- Learned: interior build costs about 70 ms (merchant) and 45 ms (destroyer) once per class, so it
  runs at ship load. One merchant hull cut costs about 1 ms. Sandbox torpedoes hit about 0.3 m below the
  waterline, so their openings are mostly submerged; the sandbox "Hit above waterline" button
  raises the opening so the interior shows from the surface.
