# Agent instructions — GREY WOLVES

Lightweight WWII submarine simulator for the web (TypeScript, Babylon.js 9, Vite 8, Vitest).
Product source of truth: [brief summary](docs/BRIEF.md) (the [PDF](docs/GREY_WOLVES_Game_Design_Technical_Brief.pdf)
only for disputes). Priority: the owner's latest instructions > confirmed brief requirements > proposals.

## Hard rules

1. **Implement only the milestone you were asked for.** Current status and what is authorized:
   [state](docs/PROJECT_STATE.md). Later milestones are never implied.
2. `src/simulation` stays pure TypeScript (no Babylon, DOM or audio). Only `src/rendering/**` and
   `src/app/**` import `@babylonjs/*`. Lint, a DOM-less typecheck and a test enforce this; never weaken them.
3. No remote/CDN assets and no mandatory network calls (AC-06). Every external asset is recorded in
   [ASSETS](docs/ASSETS.md) with origin, author and licence **before** it is committed
   ([add-asset](.claude/skills/add-asset/SKILL.md)). No ZEROED assets without a licence review.
4. Balance values are provisional and stay configurable (`src/simulation/config.ts`,
   `src/ui/helmController.ts`, rendering options). Never hard-code them elsewhere.
5. No mass dependency upgrades; install only what is missing and compatible.
6. Never create or push to a remote, deploy or publish without explicit authorization. The folder is
   not a Git repository yet (owner decision pending).
7. Measure before claiming performance; do not claim PWA installability without a real HTTPS check.
   Never report a test as passing unless it ran.
8. Minimal change: reuse existing contracts, no premature abstractions, no circular imports
   (`import/no-cycle`), preserve unrelated changes, delete dead code your change leaves behind.
9. New logic gets deterministic tests first. Keep the render loop allocation-free.
10. **Every player-facing text is translated: Spanish (default), English and Catalan.** Add new
    literals as keys in `src/i18n/locales/es.ts`, then `en.ts` and `ca.ts` in the same change, and
    read them with `t()` or `data-i18n`; never hard-code UI text ([translations](docs/I18N.md)).
11. Omit comments that restate clear names, types, or control flow. Keep comments brief and reserve
    them for information the code cannot convey on its own, such as the reason for a decision, an
    invariant, a workaround, or a non-obvious convention.

## Reading routes

Identify the area, then read only its row. Use `npm run codemap -- --query <symbol>` or
`--area <path>` before opening files; never load the whole `CODEMAP.md`.

| Area                                  | Docs                                                                                       | Entry points                                                                          | Tests                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Simulation (navigation, commands)     | [contracts](docs/ARCHITECTURE.md#contracts), [navigation](docs/GAME_SYSTEMS.md#navigation) | `src/simulation/simulation.ts`, `navigation.ts`, `config.ts`                          | `unit/navigation`, `unit/simulation`, `unit/math`                                       |
| Loop, lifecycle, restart              | [lifecycle](docs/ARCHITECTURE.md#lifecycle)                                                | `src/core/gameLoop.ts`, `src/core/lifecycle.ts`, `src/app/gameSession.ts`             | `unit/gameLoop`, `unit/lifecycle`, `integration/`                                       |
| Input and helm                        | [controls](docs/GAME_SYSTEMS.md#controls)                                                  | `src/core/input/`, `src/ui/helmController.ts`, `src/ui/touchHelm.ts`                  | `unit/keyboardInput`, `unit/helmController`                                             |
| Rendering (ocean, sky, boat, cameras) | [camera](docs/GAME_SYSTEMS.md#camera), [art](docs/GAME_SYSTEMS.md#art-direction)           | `src/rendering/gameRenderer.ts`                                                       | `unit/rendering`                                                                        |
| Naval explosions, sinking, sounds     | [naval effects](docs/GAME_SYSTEMS.md#naval-effects)                                        | `src/rendering/naval/`, `src/audio/navalSynth.ts`                                     | `unit/sinkingController`, `unit/navalFx`, `unit/navalAudio`, `integration/navalEffects` |
| Ship structural damage, breakup       | [naval damage](docs/NAVAL_DAMAGE.md)                                                       | `src/simulation/structuralDamage.ts`, `shipStructure.ts`, `hullSinkingDynamics.ts`    | `unit/structuralDamage`, `unit/hullSinkingDynamics`, `integration/destroyerDamage`      |
| Hull collisions, avoidance            | [collisions](docs/COLLISIONS.md)                                                           | `src/simulation/navalCollisions.ts`, `collisionConfig.ts`, `formationSteering.ts`     | `unit/collision*`, `integration/navalCollisions`                                        |
| Enemy naval artillery                 | [naval artillery](docs/NAVAL_ARTILLERY.md)                                                 | `src/simulation/navalArtillery.ts`, `src/rendering/naval/artilleryFx.ts`              | `unit/navalArtillery`, `integration/navalArtillery`                                     |
| Naval AI, detection & targeting       | [naval AI](docs/NAVAL_AI.md)                                                               | `src/simulation/navalDetection.ts`, `targetingSystem.ts`, `depthCharges.ts`           | `unit/navalAiSystem`, `integration/navalAiSandbox`                                      |
| HUD and menus                         | [HUD](docs/GAME_SYSTEMS.md#hud)                                                            | `src/ui/hud.ts`, `src/ui/format.ts`, `src/ui/pauseMenu.ts`                            | `unit/format`, `integration/`                                                           |
| Translations (es/en/ca)               | [translations](docs/I18N.md)                                                               | `src/i18n/index.ts`, `src/i18n/locales/`                                              | `unit/i18n`                                                                             |
| Allied boats (Wolfpack)               | [allied boats](docs/WOLFPACK_AI.md)                                                        | `src/simulation/wolfpack.ts`, `packCaptain.ts`, `src/rendering/uboat/packRenderer.ts` | `unit/wolfpackAi`, `integration/wolfpackAllies`                                         |
| Scenarios and missions                | [missions](docs/MISSIONS.md), [brief](docs/BRIEF.md#first-mission)                         | `src/gameplay/`, `src/simulation/encounters.ts`                                       | `unit/missions`, `unit/wolfpack`, `unit/encounters`, `integration/*Playthrough`         |
| Assets and licences                   | [ASSETS](docs/ASSETS.md)                                                                   | `public/`, `scripts/generate-icons.mjs`                                               | `unit/architecture` (AC-06)                                                             |
| PWA and offline                       | [PWA](docs/PWA.md)                                                                         | `vite.config.ts`, `src/main.ts`, `src/ui/pwaUpdate.ts`                                | `npm run build` + manual preview                                                        |
| Performance                           | [performance](docs/PERFORMANCE.md)                                                         | `src/rendering/engine.ts`, `src/ui/debugOverlay.ts`                                   | manual `?debug`                                                                         |
| Progress review                       | [state](docs/PROJECT_STATE.md), [roadmap](docs/ROADMAP.md), [changes](docs/changes/)       | [review-progress](.claude/skills/review-progress/SKILL.md)                            | `npm run check`                                                                         |

Also: [decisions](docs/DECISIONS.md) before changing tooling or a convention,
[architecture](docs/ARCHITECTURE.md) before touching a boundary or contract.

## Validation

- While iterating: `npx vitest run tests/unit/<file>.test.ts --reporter=agent` for one file, or
  `npm run test:affected` (runs only tests related to files changed since the last green run).
- Before closing a change: `npm run check` (typecheck + lint + format check + full suite).
  Run `npm run build` too when touching rendering, `vite.config.ts`, `main.ts`, PWA or dependencies,
  and always before integrating a milestone.
- Report counts (run/passed/failed/skipped) and failure details only; do not paste passing output.
- Browser checks (`.claude/launch.json`: `dev`, `preview`) only for visible changes; prefer
  `read_page`/console over screenshots. Say what still needs the owner's manual check.

## Documentation upkeep

Docs describe the code; they do not repeat what reading it gives you (values live in config).
After a change, update only the docs whose information became stale, and link instead of copying.

- [PROJECT_STATE](docs/PROJECT_STATE.md): capabilities, confirmed limitations, milestone status.
- [ARCHITECTURE](docs/ARCHITECTURE.md): boundaries, contracts, extension points.
- [GAME_SYSTEMS](docs/GAME_SYSTEMS.md): observable behaviour per system.
- [DECISIONS](docs/DECISIONS.md): current decisions and why.
- [ROADMAP](docs/ROADMAP.md) and [milestones](docs/milestones/): scope and acceptance evidence.
- [changes](docs/changes/): one short note per meaningful change (format in its README); never
  rewrite old notes as current state.
