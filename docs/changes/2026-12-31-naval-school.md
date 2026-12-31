# Naval training

- What: Five interactive watches with checkpoints, phase replay, contextual hints and a shared
  controls guide in both menus.
- Why: Let new captains practise with real instruments before starting a patrol.
- Where: [Naval training](../MISSIONS.md#naval-training), `navalSchool.ts`, `SchoolPanel`,
  `GameSession` and `helpReference`.
- Verified: Vitest traversal, checkpoints, coarse-pointer hints and disposal. Browser checks
  covered all five phases through completion and both guides, including chart controls at
  844 × 390. Physical touch and installed PWA review remain.
