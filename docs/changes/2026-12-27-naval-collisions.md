# Naval hull collisions

- What: vessels no longer pass through each other. Contacts are 3D, inelastic and mass-based, damage
  hulls by energy and zone, and have their own sound, shake, water and crew reports. Ships anticipate
  collisions with reaction time and bounded orders.
- Why: owner request; ships crossed each other in convoys and Wolfpack.
- Where: [collisions](../COLLISIONS.md) lists the modules.
- Verified: `tests/unit/collisionShapes`, `tests/unit/collisionFeedback`,
  `tests/integration/navalCollisions` (the acceptance scenarios) and
  `tests/integration/collisionSession` (20/30/60 FPS and compression). Volumes checked against the
  models in the browser with `?colliders`. Audio mix, camera feel and phones need the owner's check.
- Learned: adding an avoidance offset to the ordered course is not enough next to another hull; if
  the order itself leads into it, escorts stay pinned against a merchant.
