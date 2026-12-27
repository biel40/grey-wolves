# Deck gun aiming assistance

- What: estimated range, predicted fall of shot, three assistance levels, finer laying with its own
  sensitivity setting, and shots that can be followed to their splash or hit.
- Why: owner request; the gun gave no sense of range or of where a shell would land.
- Where: `gunSighting.ts`, `deckGunAimAssist.ts`, `DeckGunPanel`, `DeckGunCamera`, `ArtilleryEffects`,
  `waterPlume.ts` (finer detail for shell-sized columns only), Settings → Gameplay.
- Ballistics: unchanged. The shell build was extracted to `createDeckGunShell`, shared by the shot
  and the prediction, and shells above any possible crest now skip the wave lookup (same results).
- Verified: tests compare predicted and real falls of shot (under 2 m apart at three lays). In the dev
  build: day, sunset, night, swell, landscape and portrait phone sizes; 60 FPS while training and
  firing on the owner's PC (p99 18.7 ms); one prediction costs 0.06 ms at 1° and 0.7 ms at 30°.
- Manual: real touch device, mouse feel under pointer lock, and a low-end phone's frame rate.
- Learned: the muzzle smoke hid every splash for over two seconds, and the tracer quads lie along the
  trajectory, so the gunner sees them edge-on.
