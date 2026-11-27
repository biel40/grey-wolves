---
name: review-progress
description: Review where GREY WOLVES stands against its roadmap and acceptance criteria, cheaply. Use when asked "how are we doing", "review the progress", "audit milestone X", "is M1 done", or before starting a new milestone.
---

# Review progress

Goal: an evidence-based status report with minimal reading. Do not change code in this skill;
propose fixes and let the owner decide.

## 1. Read (only these, in order)

1. `docs/PROJECT_STATE.md` — claimed status and limitations.
2. `docs/milestones/<current>.md` — acceptance criteria and claimed evidence.
3. `docs/changes/README.md` index, then only the notes newer than the state's cut date.
4. `docs/ROADMAP.md` section of the milestone under review (scope and exclusions).

## 2. Verify (run, do not assume)

- `npm run check` — record typecheck, lint, format and test counts (agent reporter output).
- `npm run build` — record success and the main chunk sizes from the last lines only.
- For each AC: confirm the named test file exists and covers the claim:
  `npm run codemap -- --query <test or symbol>`; open a test only when the describe names are not enough.
- Scope creep: `npm run codemap -- --area src/<layer>` and compare against the milestone's
  exclusions (e.g. combat, audio, periscope code before they are authorized).
- Boundaries: `tests/unit/architecture.test.ts` passing is the evidence; do not re-audit by hand.

## 3. Report

Keep it under ~30 lines:

- Milestone, verdict (done / partly / not done) per AC with the command or test as evidence.
- Drift: docs that claim something the code or tests do not show, and code outside scope.
- What only the owner can verify (visual, device performance, HTTPS/PWA install).
- Proposed next steps, each tied to a file. Ask before updating docs or code.
