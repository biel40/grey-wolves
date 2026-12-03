# Navigation overhaul phase 3: buoyancy and ocean interaction

- What: the hull's heave, pitch and roll in the sea are damped oscillators (natural period and
  damping ratio per mode) driven by the ocean's own wave field, sampled at five stations along
  both sides of the hull; waves shorter than the hull average out. Below the surface each wave
  component's orbital motion decays as exp(-k·depth), so chop disappears within metres and the
  long swell is still felt at periscope depth; damping rises as the hull submerges, and motion
  carries through the surface instead of switching off. The dive planes now move the boat
  through their slewing actuators (depth and trim follow the actual angles, trim pumps act at
  once).
- Why: owner's navigation overhaul brief, phase 3 of 6 (sections 10–12).
- Where: `src/simulation/waves.ts` (`stepSubmarineSeaMotion`, `hullWaveTarget`, depth argument
  of `sampleWaveHeight`, `SubmarineWaveConfig`), `SeaMotionState` rates; `diving.ts`.
- Verified: `npm run check` (68 files, 566 tests) and `npm run build` pass. New
  `tests/unit/seaMotion.test.ts`: head vs beam sea, bow lifts on a rising sea, short waves
  average out, per-component depth decay, steadier at periscope depth and still when deep, no
  snap through the surface, smooth per-tick change, speed changes the encounter, 30/60/120 Hz
  and 0.25 s steps. Existing dive timing and no-overshoot tests pass with the actuator coupling.
- Learned: amplitudes stay close to the old filter (surfaced, Beaufort 3–4: about 1° roll and
  0.7° pitch RMS, 0.16 m heave); roll at periscope depth drops to about 0.1°. Periods (heave 4.3 s,
  pitch 4 s, roll 8 s) are estimates. Surge, sway and yaw are not wave-driven. The menu cinematic
  still uses the old render-side filter. The browser pane gave no animation frames, so the
  ride needs the owner's check in a visible browser.
