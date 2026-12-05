# Owner-supplied klaxon, explosion and metal-hit audio

- What: the dive alarm now plays a WWII U.S. Navy dive klaxon (same `alarm.mp3` cue); a real
  explosion recording joins the `hull-impact` variants, and a dry metal-plate hit joins
  `metal-impact` and fills the previously silent `metal-debris` category.
- Why: owner supplied the recordings (source folder outside the repo) and asked to put them in the
  game.
- Where: `public/assets/audio/sfx/submarine/alarm.mp3`, `sfx/impact/impact-explosion.mp3`,
  `sfx/impact/metal-plate-hit.mp3`; `IMPACT_AUDIO_REGISTRY` in `src/core/navalImpactRegistry.ts`;
  [ASSETS](../ASSETS.md), [audio credits](../../public/AUDIO_CREDITS.md).
- Verified: licences read on the source pages (Public domain, CC0 1.0, CC BY 4.0). `npm run check`:
  717/721 pass; the 4 failures are full-suite 5 s timeouts in integration tests that fail the same
  way without this change and pass in isolation. `npm run build` OK. Mix levels in a visible
  browser are left for the owner.
- Learned: the sources were `.wav`/`.ogg`, converted to mono 44.1 kHz 96 kbps MP3 to match the
  precache pattern. The clipped explosion overshoots after MP3 encoding unless the downmix uses
  `pan` before gain.
