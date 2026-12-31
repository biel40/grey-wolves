# Autonomous allied boats in Wolfpack

- What: Nachtwolf, Seefalke, Nordstern and Eisenhai fight the convoy battle under their own
  commanders, can be hunted, damaged and sunk, report by radio and appear on the chart. The
  mission moves to October 1941 (HX 154 / SC 48).
- Why: Owner request. The pack used to be two radio points without hulls.
- Where: [allied boats](../WOLFPACK_AI.md), `wolfpack.ts`, `packCaptain.ts`,
  `wolfpackCoordinator.ts`, `packRenderer.ts`, `liveryPlugin.ts`. Detection, targeting, artillery,
  depth charges, aviation and collisions now accept any boat. `aviation.pack` was removed.
- Verified: full suite (1101 passed), typecheck, lint, format and production build. In eight
  seeds of 18 minutes every pack attacked, about half of the torpedoes hit, and results ran from no
  sinking to two merchants sunk or a boat lost. Browser: menu,
  briefing, chart, radio log, debrief, liveries and
  [frame time](../PERFORMANCE.md#measurements). The owner still needs to judge pacing, balance and
  phones.
- Learned: escorts already collided with each other while hunting without the pack. Balance shifts
  with any AI change, so compare several seeds.
