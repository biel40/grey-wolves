# Legionnaire title sequence and Missions placeholder

- The iris reopens on a beat of the local recording after a key, click or gamepad gesture.
  The camera eases back as the title lands. Missions (WIP) is visible in all three languages
  and skipped by keyboard navigation.
- The owner wanted to preserve the two-shot atmosphere and fit the music regardless of when
  the player enters. The theme keeps playing through the cut.
- `MenuMusic` supplies playback time through `GameApp`. `MainMenu`, `MenuScene` and the title
  styles share timing from `src/core/menuTiming.ts`.
- `npx vitest run --maxWorkers=4 --reporter=agent` passed all 794 tests after three timeouts
  under concurrent load. `npm run build` passed. `npm run check` stopped at an existing formatting
  issue in the 2026-12-05 owner audio note. All changed files passed Prettier.
- Browser checks covered the 3D menu, compact 2D fallback and arrow navigation. Final listening
  on the owner's sound setup remains open.
