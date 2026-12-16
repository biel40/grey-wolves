# Convoy reaction in Happy Times

- What: Escort search starts on the planning tick after damage. Subsequent incidents extend
  the alert, and merchants spread out and vary speed.
- Why: Patrol dwell, overlapping broadcasts and short search timers could mask convoy damage.
- Where: [Naval AI](../NAVAL_AI.md#convoy-alerts) and the convoyAlert integration tests.
- Verified: Simulation coverage includes launch cues, first impact, escalation, surface contact
  and loss. Visual pacing and mobile performance still need a device check.
