# Current decisions

Each entry: the decision, then why. Change an entry when the decision or its reason changes; keep
superseded context in [changes](changes/), not here.

- **Accessible simulation (owner, brief).** Tactical depth without naval procedures; aids on by
  default. Every mechanic must be learnable from the HUD and feedback alone.
- **Pure, deterministic simulation.** `Simulation.step` is framework-free with a fixed 1/30 s tick
  and interpolated rendering, so behaviour is testable without WebGL and reproducible (AC-04).
- **One WebGL context, disposable sessions.** Restart disposes and rebuilds the whole session
  instead of resetting fields, so leaks are provable by test (AC-05) and mobile GPUs are not
  asked for a second context.
- **`src/app/` beside `main.ts`.** Deviation from the brief's tree so composition is importable
  and testable; `main.ts` keeps only side effects.
- **oxlint instead of ESLint.** TypeScript 7 (native `tsc`) no longer exposes the JS compiler API,
  and `typescript-eslint` needs `typescript <6.1`. Revisit when it supports TS 7.
- **Procedural Type VIIC (U 96) with Web Worker PBR textures.** No freely usable licensed GLB was
  available without external login/tooling, so the boat is built deterministically in pure TS
  (`src/rendering/uboat/`) with 4 LODs and 3 PBR materials. A fast 256 px set renders immediately
  while a Web Worker upgrades to 512 / 1024 / 2048 px off the main thread.
- **Shared-wave displaced ocean & surface wake.** A 5-component wave spectrum (`waves.ts`) drives
  both the ocean `ShaderMaterial` vertex displacement and CPU boat buoyancy (heave, pitch, roll),
  plus conforming bow foam and curved stern wake ribbons. The surface stays gently translucent so
  a submerged boat remains readable from the external camera.
- **Offline lighting presets & procedural IBL.** Four Atlantic presets (`day`, `overcast`,
  `sunset`, `night`) update sky, lights, fog, ocean and a 32×32 procedural `RawCubeTexture` so PBR
  metals and wet clear-coat paint reflect the active sky with zero external network assets (AC-06).
- **Configurable graphics quality profiles.** `low`, `medium` and `high` (`src/rendering/quality.ts`)
  scale texture resolution, LOD hand-over distances, ocean grid subdivisions, wake/detail toggles
  and DPR cap live from the pause menu.
- **Physical dive model, keel-depth reference.** Depth is keel depth (depth-gauge convention) so
  the periscope band matches the model geometry; diving is ballast + buoyancy + hydroplanes with a
  braking-curve planesman, not a timed animation. Tuned against owner duration/pitch targets
  (gameplay values, not historical specifications).
- **Helm always answers.** The boat turns even at very low speed (accessibility aid over realism).
- **Text over colour.** Ordered values carry an `ORD` label; state is never colour-only.
- **Controlled PWA updates.** `registerType: 'prompt'` and a "Reload" toast; never a silent update.
- **Performance guard rails.** DPR capped by quality profile (max 1.5), no real-time shadow maps
  or GPU particle systems, cached procedural geometry/textures, allocation-free render loop.
  Targets are not results until [measured](PERFORMANCE.md).
- **Known `npm audit` advisories accepted.** Moderate `glob`/`minimatch` advisories come through
  `workbox-build` (build-time only, not shipped); the suggested fix downgrades vite-plugin-pwa.
- **Agent-first docs.** `AGENTS.md` routes each area to one doc, one entry point and its tests;
  `CODEMAP.md` is generated and queried, never read whole; tests run by impact. Goal: an agent
  can review or extend the project while reading as little as possible. Pattern taken from ZEROED.
- **Docs and code in English (owner).** Matches the codebase and costs fewer tokens; the brief PDF
  stays in Spanish.
- **No Git yet.** The folder is not a repository; creating one or any remote is the owner's call.
  Tooling (`codemap`, `test:affected`) works without Git.
