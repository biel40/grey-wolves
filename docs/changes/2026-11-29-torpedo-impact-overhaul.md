# Torpedo impact, water explosion & ship physics overhaul

- What: Replaced the simultaneous burst with a 5-phase overlapping torpedo impact sequence led by a
  multi-shell 3D thin-instanced water column (dense opaque core, churning base boil dome,
  quality-scaled branching water jets and collapsing outer curtains), ocean shader blast heave and
  irregular foam/turbulence, class-scaled damped structural hull vibration and aerodynamic pooled
  3D debris, six preloaded licensed recorded spatial impact audio clips with soft bus limiting and
  perspective filtering, and expanded `?navalfx` sandbox controls (`Salvo ×3`, `Close-up` view,
  and per-layer isolation checkboxes).
- Why: Bring torpedo impacts closer to Silent Hunter III/IV realism (water-dominant mass, physical
  ship inertia and layered underwater/above-water acoustics) while staying browser/mobile friendly.
- Where: `src/rendering/naval/navalFxConfig.ts`, `src/rendering/naval/waterPlume.ts`,
  `src/rendering/naval/navalEffects.ts`, `src/rendering/ocean.ts`,
  `src/rendering/naval/shipProfiles.ts`, `src/rendering/naval/sinkingController.ts`,
  `src/rendering/ships/shipDebris.ts`, `src/rendering/ships/merchantShip.ts`,
  `src/rendering/ships/fleetRenderer.ts`, `src/audio/audioConfig.ts`, `src/audio/navalSynth.ts`,
  `src/audio/gameAudio.ts`, `src/rendering/naval/navalSandbox.ts`, `src/ui/navalSandboxPanel.ts`,
  `public/assets/audio/sfx/impact/*.mp3`, `docs/ASSETS.md`.
- Verified: `npm run typecheck`, `npx oxlint --quiet`, `npm run test:full`, and `npm run build`
  all pass. Live 60 FPS visual look/feel and audio mix still require the owner's review in a
  visible browser (Chrome remote debugging unavailable in this environment).
- Learned: Keeping structural hull whipping on separate additive outputs (`vibrationY`,
  `vibrationPitchRad`, `vibrationRollRad`) preserves `SinkingController` frame-smoothness and
  foundering-deadline invariants while still delivering visceral per-class steel shudder on impact.
