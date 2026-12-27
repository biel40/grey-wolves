# Diesel exhaust smoke

- What: the Type VIIC smokes from its two hull outlets while the diesels run: dark, uneven coughs
  on starting (3.8 s), a faint pulsing haze under way, more while the load rises and at full power.
- Why: owner request for subtle, historically placed exhaust.
- Where: `dieselExhaust.ts` (pure model and `DIESEL_EXHAUST_CONFIG`), `dieselExhaustSystem.ts`
  (one pooled particle system), wired in `gameRenderer.ts`. Propulsion is only read.
- History: the [AMP vent guide](https://www.uboatarchive.net/Modeling/vent_patterns.pdf) puts one
  outlet on each side, above the rear vent line. The hull already modelled U 96's style 2, so the
  emitters use that geometry (`EXHAUST_Z`) and no fitting was added.
- Behaviour: nothing is emitted on the motors, with the shafts stopped, or while the local wave
  covers an outlet. Live puffs stay in world space and disperse. A boat first seen under way does
  not replay the start. A snorkel can pass its own `outlets`.
- Limits: the project has one constant wind (`NAVAL_FX_CONFIG`), so presets change light, not wind.
  There is no recorded diesel start cue; smoke starts at the rpm where the diesel loop fades in.
- Verified: `unit/dieselExhaust`, and by eye in the dev build (start, full power, turn, dive and
  surface, cameras, four lighting presets, high and low quality). Mobile is untested.
- Learned: `Particle.initialColor` is free per-particle storage that survives Babylon's recycling.
