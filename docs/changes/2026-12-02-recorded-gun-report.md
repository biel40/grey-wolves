# Recorded naval gun report

- What: The destroyer's `gunFire` cue now plays a recorded gun shot instead of sped-up impact
  clips. One 1.40 s clip (17.2 KB) cut from the soundtrack of a U.S. Navy video of USS Curtis
  Wilbur firing her 5-inch Mk 45 (Wikimedia Commons, CC BY 3.0): declipped, high-passed, faded
  over the deck-wind bed and loudness-normalized. The old layered mix remains as fallback. Gunfire
  cues are now muffled for underwater and interior listeners.
- Why: Owner asked for a dedicated licensed gun recording after the artillery change.
- Where: `public/assets/audio/sfx/gunfire/gun-report.mp3` (new); `src/audio/audioConfig.ts`
  (`NAVAL_GUNFIRE_AUDIO_CUES`, `NAVAL_GUNFIRE_PERSPECTIVE_MIX`, `fallback` layers),
  `gameAudio.ts` (shared preload, fallback selection); `docs/ASSETS.md`, `public/AUDIO_CREDITS.md`.
- Verified: download SHA-1 matched Commons; `tests/unit/navalAudio.test.ts` (20 pass, 3 new);
  full suite 496/498 (the two failures are docs-budget pre-existing and, at the time, a link fixed
  in this change); `vite build` precaches the clip (55 entries). `npm run build` typecheck was
  blocked by another session's unfinished files. Not listened to: the owner must judge the sound.
- Learned: the video's mic clipped on the blast (133 samples) and the deck wind sits only ~10 dB
  under it; parentheses in Commons URLs must be percent-encoded for the doc link test.
