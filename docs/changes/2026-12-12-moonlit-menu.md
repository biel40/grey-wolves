# Moonlit title sequence

- The owner asked for a more distinctive night at sea. Both opening shots now show the moon,
  drifting clouds and a trail of light on the waves. The periscope closes in on the merchant.
  A low bow view opens into a four-beat tracking shot with a new wolf emblem and brass accents.
- `MenuScene` aligns the light and ocean with `menuNightSky.ts` at each cut and resize.
  The sky and reflection are opt-in. Patrol presets and gameplay optics are unchanged.
  `TitleBackdrop` paints the corresponding low-quality views.
- Verified the two shots in the local browser at desktop and portrait sizes, the compact menu
  in landscape and the Canvas fallback. Physical phone and speaker review remains open.
- `npm run build` passed. `npx vitest run --maxWorkers=4 --reporter=agent` passed 802 tests.
