# Naval structural damage, sinking and breakup

Ships whose class declares a `structure` layout (`src/simulation/vesselClasses.ts`; today the
G-class destroyer, `G_CLASS_DESTROYER_STRUCTURE`) take damage section by section instead of a
single hit counter. Other classes keep the global `integrity` path. Balance:
`DEFAULT_STRUCTURAL_DAMAGE_CONFIG` in `src/simulation/config.ts`; presentation tuning:
`HULL_DYNAMICS_TUNING` and `NAVAL_FX_CONFIG.funnel`.

## Simulation (pure TypeScript)

- `structuralDamage.ts`: watertight sections stern → bow with integrity, flooding (rate, side),
  fire, visual damage, breaches and component health, tied by girder joints.
  `applyStructuralHit` resolves a torpedo or shell at its ship-local point: it wrecks the struck
  section, shares damage with neighbours, weakens nearby joints (far more under the keel), opens a
  breach and may start a fire. `stepShipStructure` floods, spills over failed bulkheads, burns,
  fatigues weakened joints under uneven flooding and may break the hull in two.
- `deriveStructuralMetrics`: buoyancy margin, trim, list, propulsion (steam × drive chains),
  steering, gunnery, ASW, command, `immobilized`, `withdrawing`, `mortal` and the cause of loss
  (`flooded`, `broken`, `capsized`). Outcomes per hit: `STRUCTURAL_OUTCOMES`.
- `shipStructure.ts` projects the structure onto `NavalShipState`: integrity never rises, a mortal
  hull becomes `heavilyDamaged` with `founderS` scaled by its cause of loss, list/sinkage/trim come
  from the water aboard, and navigation limits shrink with propulsion and steering
  (`damagedClassConfig`).
- Gameplay consequences: immobilized → `DISABLED`; heavy damage → withdrawal
  (`RETURNING_TO_PATROL`, reason `damageWithdraw`, see [naval AI](NAVAL_AI.md)); destroyed gun
  mounts and depth-charge racks stop firing (`structuralWeaponLost`).

## Presentation

- `HullSinkingDynamics` (`src/rendering/naval/hullSinkingDynamics.ts`, Babylon-free) drives one
  hull body, or two after a girder failure, from the flooding of the sections each contains:
  settling and trim/list while afloat, loss of buoyancy and a plunge by the heavy end (bow, stern,
  near level or capsize), and for a broken hull two halves that hinge, drift apart and sink at
  their own rate and angle. Wrecks freeze and hide below `restDepthM`. A side detonation kicks
  the bodies (heave, roll, pitch).
- `DestroyerShip` parents everything to two body nodes. On a break it swaps the whole-hull LODs
  for halves clipped once along a ragged cut (`hullFracture.ts`, cached per joint by
  `buildDestroyerBreakup`), each closed by a charred recessed bulkhead, broken frames and decks and
  torn plating; fittings forward of the cut move to the fore body. Break FX: snap/crack bursts,
  boiler steam in the machinery spaces, splash and fragments.
- Fires and smoke come from each damaged section (riding its body); bubbles and foam follow the
  actual descent and fade once everything is under. Wrecked gun mounts stay slewed and drooping.
  A torpedo hit is followed by tearing-steel (and boiler-steam) cues.
- Funnel smoke: each funnel mouth (`DESTROYER_FUNNELS`) is an emitter on the ship emitter
  (`setFunnels`). Puffs spawn just above the open mouth in world space, rise, drift with the wind
  and keep only part of the ship's velocity, so the column trails behind instead of being dragged.
  Exhaust scales with speed and surviving propulsion; soot with the funnel section's fire and
  damage. Drowned boilers, submerged mouths or a sunk ship stop it.
- Classes without a layout, sandbox previews and forced sinking variants keep `SinkingController`.

## Dev sandbox (`?destroyer`)

Section selector and intensity; torpedo or under-keel hit at the section, flood, ignite, collapse
the joint forward of it, reset (repair) the destroyer, and toggle funnel emitter markers. The
overlay lists every section (integrity, flooding, fire, breaches, lost components), each joint's
girder strength, systems, trim/list and outcomes.

## Extending to other classes

Add a `structure` layout to the class (sections, components with roles, joint strengths, reserve
buoyancy) and give its view the same two-body setup plus a `HullSectionProfile` for fracture
faces. Tests: `unit/structuralDamage`, `unit/hullSinkingDynamics`, `unit/hullFracture`,
`integration/destroyerDamage`.
