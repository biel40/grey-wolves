# Destroyer structural damage, breakup and funnel smoke

- What: the G-class destroyer takes sectional damage (sections, components, girder joints) with
  real gameplay effects: lost speed, steering and weapons, `DISABLED`/withdrawal, flooding, fires,
  capsize or break-in-two. Its view sinks each hull body from the water in its sections; a broken
  hull splits into two halves with ragged fracture faces that sink independently. Funnel smoke now
  comes out of the funnel mouths in world space. Torpedo hits kick the hull and are followed by
  tearing-steel/boiler-steam cues. Dev sandbox (`?destroyer`) gained section tools and a readout.
- Why: owner spec "Destructor Visual Overhaul & Structural Damage System".
- Where: `src/simulation/structuralDamage.ts`, `shipStructure.ts`, `vesselClasses.ts`
  (`G_CLASS_DESTROYER_STRUCTURE`), `config.ts`; `src/rendering/naval/hullSinkingDynamics.ts`,
  `navalEffects.ts` (funnel emitters); `src/rendering/ships/hullFracture.ts`,
  `destroyerGeometry.ts`, `destroyerShip.ts`; `src/ui/destroyerSandboxPanel.ts`.
- Verified: see the session report; new tests `unit/structuralDamage`, `unit/hullSinkingDynamics`,
  `unit/hullFracture`, `integration/destroyerDamage`.
- Not done: the H/I-class model redesign and new wear materials; performance not measured.
- Learned: smoke was dragged with the hull because ship smoke spawned at deck points relative to
  the moving hull with no exhaust source; funnel puffs must inherit only part of the ship velocity.
  A debug girder collapse leaves `hits` at 0, so "repaired" means whole, unhit and dry.
