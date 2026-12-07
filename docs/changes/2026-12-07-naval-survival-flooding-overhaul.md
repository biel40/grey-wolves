# Naval survival states, progressive flooding & contextual contact HUD

- What: Unified 5-state naval survival machine (`OPERATIONAL`, `DAMAGED`, `CRITICAL`, `DOOMED`,
  `SUNK`), extended sectional watertight subdivision and fixed-tick sinking physics to merchant
  cargo ships (`MERCHANT_CARGO_STRUCTURE`), added a compact Silent Hunter-style contextual contact
  status HUD (`Hundimiento irreversible` when doomed) and deduplicated crew comms confirmations in
  Spanish, English and Catalan.
- Why: Let players tell at a glance whether a struck freighter or destroyer is irreversibly
  sinking or still needs another torpedo, with single devastating hits able to sink vessels
  progressively without HP-bar grinding.
- Where: `src/simulation/structuralDamage.ts`, `shipStructure.ts`, `vesselClasses.ts`, `ships.ts`,
  `config.ts`, `artilleryImpacts.ts`, `src/rendering/ships/merchantShip.ts`, `destroyerShip.ts`,
  `fleetRenderer.ts`, `src/ui/contactStatusModel.ts`, `contactStatusHud.ts`, `hud.ts`, `reports.ts`,
  `commsLog.ts`, `naval.css`, `src/i18n/locales/{es,en,ca}.ts`,
  `tests/unit/navalSurvivalSystem.test.ts`.
- Verified: `npm run typecheck`, `npm run lint`, `npm run build`, Prettier check on all touched
  files, and full Vitest suite (`--maxWorkers=4`). Visual look & feel of merchant progressive
  flooding and the contextual contact HUD across stations need owner review in a visible browser.
- Learned: `SinkingPhase` for structured hulls must only report `SINKING` once the vessel is
  actually doomed/broken, not while a surviving `DAMAGED` hull settles to a deeper waterline.
