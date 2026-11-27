# Camera-aware waterline audio

- What: `GameAudio.setListenerWater(blend)` takes the renderer's camera water blend each frame.
  The sea bed (surface waves vs. submerged hull) switches on the camera with hysteresis, and a
  low-pass on outside sounds (sea surface, diesel) sweeps in log space between air and underwater
  cutoffs. Tuning lives in `AUDIO_MIX` and the per-cue `muffled` flag in `audioConfig.ts`.
- Why: Owner request that audio follow the camera across the waterline, like the visual
  atmosphere, instead of the boat's depth.
- Where: `src/audio/{gameAudio,audioConfig}.ts`, `src/rendering/gameRenderer.ts`
  (`cameraWaterBlend`), `src/app/gameSession.ts`.
- Verified: `npm run check` (176 tests) and `npm run build` passed; unit test covers hysteresis,
  routing and cutoff. Live listening not done (browser pane hidden); needs the owner's ear.
