# Destroyer sinking continuity and persistent damage

- **What** Two severe stern hits can fracture the adjacent joint. Hull and deck breaches remain
  visible as each fragment descends and settles on the seabed.
- **Why** The foundering countdown stopped the flooding model while rendering continued to use
  the last flooding snapshot. Hits near the stern tip could also miss most of the adjacent girder.
- **Where** `structuralDamage.ts`, `hullSinkingDynamics.ts`, `shipHitGeometry.ts`, the destroyer
  view and its development sandbox. See [naval damage](../NAVAL_DAMAGE.md).
- **Verified** Projectile, structural damage, full descent, frame cadence and resource lifecycle
  tests. WebGL inspection above and below the waterline in `?destroyer`.
