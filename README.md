# GREY WOLVES

A lightweight 3D naval simulator set in WWII, inspired by Silent Hunter II/III. It aims for
an **accessible simulation**: tactical depth and a sense of command without complex naval
procedures. It is web-first (PWA), with native adaptations planned later.

**Status:** Milestone 1 (first prototype) is implemented: a training scenario in the North
Atlantic where you can navigate and dive a placeholder submarine with an external camera and a
HUD. There is no combat yet. Design brief: [`docs/GREY_WOLVES_Game_Design_Technical_Brief.pdf`](docs/GREY_WOLVES_Game_Design_Technical_Brief.pdf).
Agent and contributor guide: [`AGENTS.md`](AGENTS.md); status: [`docs/PROJECT_STATE.md`](docs/PROJECT_STATE.md).

## Quick start

Requires Node.js ≥ 20.19 (developed on Node 24).

```sh
npm install
npm run dev        # http://localhost:5173  (add ?debug for the performance overlay)
```

To build and test the production PWA:

```sh
npm run build
npm run preview    # http://localhost:4173, offline-capable after the first visit
```

## Controls

| Input            | Action                                                                |
| ---------------- | --------------------------------------------------------------------- |
| `W` / `S`        | Ordered speed up / down (or Free Roam forward / back)                 |
| `A` / `D`        | Ordered heading port / starboard (or Free Roam strafe left / right)   |
| `,` / `.` / `Z`  | Direct rudder port / starboard (5° steps) / amidships                 |
| `0`–`5`, `6`–`9` | Telegraph: all stop … ahead flank, back slow … back emergency         |
| `Q` / `E`        | Ordered depth shallower / deeper (or Free Roam descend / ascend)      |
| `X`              | Alarm (crash) dive                                                    |
| `P`              | Raise / lower periscope                                               |
| `G`              | Open / close outer bow and stern torpedo doors                        |
| `T`              | Launch bow test torpedo (requires open torpedo doors)                 |
| `R`              | Launch stern Tube V torpedo astern (requires open torpedo doors)      |
| `C`              | Toggle Free Roam observation camera (restores previous external mode) |
| `V`              | Switch external follow camera (`orbit` / `chase`)                     |
| `Shift` / `Ctrl` | Free Roam accelerated / precision movement                            |
| `Esc`            | Pause menu (resume, restart scenario, display settings, controls)     |
| `` ` ``          | Performance overlay                                                   |
| Mouse / wheel    | Orbit & zoom (external); pointer-lock / drag look & speed (Free Roam) |
| Touch            | Drag to orbit, pinch to zoom, on-screen helm buttons                  |

Hold a helm key to repeat the order. The boat answers gradually: speed, heading and depth ease
toward the ordered values, and the HUD shows the ordered value (`ORD`) until it is reached.
Submerged top speed is lower than surfaced top speed. Depth is keel depth (a surfaced boat reads
its ~5 m draught); the first step down orders periscope depth (13 m). Dives take tens of seconds:
the boat floods its tanks, tips bow-down, brakes and levels off. The game pauses when the tab is
hidden.

## Scripts

| Script                                | Purpose                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `dev`, `build`, `preview`             | Vite dev server, production build (typecheck first), preview of `dist/`   |
| `typecheck`                           | TypeScript 7 on the project, plus a DOM-less check of `src/simulation`    |
| `lint`, `lint:fix`                    | oxlint                                                                    |
| `format`, `format:check`              | Prettier                                                                  |
| `test`, `test:watch`, `test:coverage` | Vitest unit + integration tests                                           |
| `test:affected`, `test:full`          | Tests related to changes since the last green run / whole suite (compact) |
| `check`                               | typecheck + lint + format check + full suite                              |
| `icons`                               | Regenerate the provisional PWA icons                                      |
| `codemap`                             | Symbol map for agents (`--area <path>`, `--query <text>`)                 |

## Documentation

| Topic                           | Where                                                              |
| ------------------------------- | ------------------------------------------------------------------ |
| Status, limitations, milestones | [PROJECT_STATE](docs/PROJECT_STATE.md), [ROADMAP](docs/ROADMAP.md) |
| Architecture and contracts      | [ARCHITECTURE](docs/ARCHITECTURE.md)                               |
| Decisions and reasons           | [DECISIONS](docs/DECISIONS.md)                                     |
| Game behaviour                  | [GAME_SYSTEMS](docs/GAME_SYSTEMS.md)                               |
| Product brief (summary)         | [BRIEF](docs/BRIEF.md)                                             |
| PWA, performance                | [PWA](docs/PWA.md), [PERFORMANCE](docs/PERFORMANCE.md)             |
| Change history                  | [changes](docs/changes/)                                           |

`npm run codemap` writes a symbol map (`CODEMAP.md`, not versioned); `npm run test:affected`
runs only the tests related to files changed since the last green run.

## Assets & licences

See [`docs/ASSETS.md`](docs/ASSETS.md). Icons are generated in the repo and textures at runtime.

Music: "Legionnaire" by [Scott Buckley](https://www.scottbuckley.com.au) – released under
CC-BY 4.0. www.scottbuckley.com.au
