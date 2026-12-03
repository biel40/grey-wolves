# Navigation overhaul phase 4: wakes, hydrodynamic effects and engine audio

- What: engine audio follows the shafts. Diesel and electric loops are silent at all stop and
  while coasting, fade in as the shafts spin up, follow rpm in level and pitch, and fade out on
  spin-down without restarting; the motor-start cue plays when submerged shafts start turning
  (owner's request: no engine sound while stopped). Flow past the hull lifts the water ambience
  with speed. The stern wake is raised by way or screw wash (accelerating, backing) and spreads
  in place as it ages. Bubbles now need an air source (venting, blowing, screw cavitation at high
  rpm in shallow water, onset rising with depth); depth changes alone no longer emit them. A new
  pooled bow-spray system fires when the stem slams into a sea it reaches.
- Why: owner's navigation overhaul brief, phase 4 of 6 (sections 13–14), plus the owner's
  engine-audio note.
- Where: `src/audio/gameAudio.ts` (`engineMix`), `audioConfig.ts` (`runningRpm`, `engagedRpm`,
  `flowNoiseGain`); `src/rendering/wake.ts` (`sternWakeIntensity`, `wakeHalfWidth`, new config
  fields, destroyer config); `diveVisuals.ts` (`cavitationLevel`, `bowSprayLevel`, levels);
  `diveEffects.ts` (screw bubbles, `diveBowSpray`).
- Verified: `npm run check` (69 files, 580 tests) and `npm run build` pass. New tests: silence at
  all stop and while coasting, diesel start/follow/stop on one loop, motor start on shaft start,
  `engineMix`, wake intensity/spread, cavitation onset vs depth, bow spray gating, no bubbles from
  depth changes.
- Learned: no recorded diesel start/stop, rudder gear or wave-slap assets exist, so fades stand
  in and nothing was synthesized; these are pending assets. The wake is one ribbon (both screws'
  wash combined). In the default sea bow spray is occasional. The browser pane gave no animation
  frames: look and sound need the owner's check in a visible browser.
