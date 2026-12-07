# Destroyer combat theme

- What: "Goliath" plays while a live destroyer engages or hunts the boat (new `destroyerCombat`
  mood); it still plays on an overstressed hull, without restarting between the two.
- Why: owner request.
- Where: `MUSIC_MOODS` / `MUSIC_DIRECTOR` (`src/audio/audioConfig.ts`), `musicDirector.ts`,
  `patrolMusic.ts`.
- Verified: unit tests for the mood and the track handover; not listened to in the browser.
