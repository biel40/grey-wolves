# Faster, livelier Flak and deck gun

- What: the Flak cycles at 450 rounds per minute (about 240 before) with a shorter magazine change,
  and the 8.8 cm reloads in 2.4 s (3.8 s before). Barrel, bolt, magazine and breech now move, spent
  brass is ejected, and every 20 mm round is a visible tracer.
- Why: both guns felt slow. The whole Flak, gunner's eye included, slid back on each shot, so the
  recoil could not be seen, and muzzle flashes could expire before their first drawn frame.
- Where: `artilleryMount.ts`, `navalArtilleryProfiles.ts`, `gunAnimation.ts`, `gunCasings.ts`,
  `artilleryFx.ts`, `deckGunCamera.ts` and the 20 mm path in `artilleryAudioController.ts`.
- Verified: unit tests for cadence, recoil and reload stages; WebGL frame sequences of both guns
  at night. Daylight, sound and the effect on aircraft difficulty need the owner's playtest.
