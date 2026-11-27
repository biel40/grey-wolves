# Gameplay ship foundering

- What: Mortally damaged ships (`heavilyDamaged`) now founder in gameplay: after `founderS` they
  become `sunk`, stop, and torpedoes run over the wreck. Each further hit cuts the remaining
  afloat time. The sinking presentation paces itself to that deadline (bounded, smoothed), so
  the hull goes under just before the ship sinks in gameplay.
- Why: Owner approved adding a "sunk" state so wrecks stop taking torpedo hits.
- Where: `src/simulation/{types,config,ships}.ts` (`ShipDamageState` `sunk`, `founderS`,
  `founderingS`, `DEFAULT_SHIP_DAMAGE_CONFIG`), `src/rendering/naval/sinkingController.ts`
  (`founderRemainingS` pacing), `src/rendering/ships/merchantShip.ts`.
- Verified: typecheck, lint (0 errors), full suite (25 files / 220 tests) and `npm run build`
  passed. New tests: `unit/shipFoundering`, deadline pacing in `unit/sinkingController`, and an
  end-to-end foundering case in `integration/navalEffects`.
- Learned: sunk ships must stay in the snapshot; the fleet renderer disposes views of ships that
  disappear from it, which would make the wreck vanish.
