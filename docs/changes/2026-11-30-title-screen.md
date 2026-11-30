# Cinematic title screen and main theme

- What: The game opens on a title screen: periscope gate, procedural split-waterline U-boat
  backdrop, main menu (Begin patrol, Options, Credits), dive-and-orders transition into the
  patrol, and a way back from the pause menu and Game Over. Main theme "Legionnaire" by Scott
  Buckley (CC BY 4.0), re-encoded to 160 kbps (3.74 MB) so it fits the offline precache.
- Why: Owner request for an epic, wartime, tense main menu with the supplied track; follow-up
  that it should read clearly as a submarine game and that the music matters from the start.
- Where: `src/ui/{mainMenu,titleBackdrop}.ts`, `src/ui/titleScreen.css`, `src/audio/menuMusic.ts`,
  `MENU_THEME` in `src/audio/audioConfig.ts`, `GameAudio.unlock()`, `GameApp` (`mainMenu`,
  `reducedMotion`), `PauseMenu` (`allowMainMenu`), `GameSession` (`mainMenu`), `src/main.ts`
  (`?skipmenu`); asset row in [ASSETS](../ASSETS.md#main-menu-theme).
- Verified: typecheck, lint, `npm run test:full` (38 files, 320 tests passed), `npm run build`
  (theme in the precache). Browser: gate, reveal, menu and dive hand-off checked in the dev
  preview at 800×600 and 1280×720. Not verified: audible output (whether autoplay is granted
  before the first key depends on the browser), touch devices, offline preview.
- Learned: The theme is an `<audio>` element, not a decoded buffer: 3 minutes decoded would be
  about 66 MB. Its play() may be refused before a gesture, so `MenuMusic` rewinds the fade on
  refusal and the gate retries; an attempt counter keeps an old refusal from silencing a newer
  success.
