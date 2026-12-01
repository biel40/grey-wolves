# Official soundtrack

- What: the owner's Scott Buckley soundtrack (19 tracks, CC BY 4.0, each checked on its page)
  replaces the three synthesized patrol cues. A pure `MusicDirector` picks a mood from the
  simulation (calm surface/submerged, dive, alarm dive, periscope contact, chase, tube doors
  open, torpedo running, kill, hull danger, loss) and `PatrolMusic` streams and crossfades it.
  Credits panel crossfades to "Age of Wonder"; the Credits text names every track (es/en/ca).
- Why: owner request — use the whole soundtrack where it fits best.
- Where: `src/audio/musicDirector.ts`, `src/audio/patrolMusic.ts`, `SOUNDTRACK` /
  `MUSIC_MOODS` / `MUSIC_DIRECTOR` / `MENU_CREDITS_THEME` in `audioConfig.ts`,
  `GameSession.#updateMusic`, `MenuMusic.showCredits`, `MainMenu.onPanelChange`; music removed
  from `GameAudio`; `vite.config.ts` precaches menu music only.
- Verified: see the session report (unit tests for director, player, menu crossfade, GameAudio).
  Manual: listen in game — mix levels against the effects and the mood thresholds are provisional.
- Learned: tracks were re-encoded 320→128 kbps (Hunted copied, source already 128 kbps); levels
  even out the measured EBU R128 loudness (Hyperion and Rise Above are ~5–8 LU quieter).
