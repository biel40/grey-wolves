# Agent-first docs

- What: the monolithic `CLAUDE.md` was split, following the ZEROED pattern, into a short
  `AGENTS.md` (hard rules, reading routes, validation, doc upkeep) and topic docs in `docs/`
  (`BRIEF`, `PROJECT_STATE`, `ARCHITECTURE`, `DECISIONS`, `GAME_SYSTEMS`, `ROADMAP`, `PWA`,
  `PERFORMANCE`, `milestones/M1`). `CLAUDE.md` now only imports `AGENTS.md`.
- Why: owner request — any agent must be able to review progress while reading as few tokens
  as possible.
- Where: `AGENTS.md`, `docs/`, `.claude/skills/` (`review-progress`, `add-asset`),
  `scripts/codemap.mjs` (`npm run codemap`), `scripts/test-impact.mjs` (`npm run test:affected`,
  `test:full`), `tests/unit/docs.test.ts` (links and anchors in agent docs must resolve).
- Learned: Vitest 5 ships an `agent` reporter (summary only); `vitest related` accepts test files
  too. Both scripts work without Git because the folder is not a repository yet.
- Source code was not restructured: the `src/` layers already match the brief's boundaries.
