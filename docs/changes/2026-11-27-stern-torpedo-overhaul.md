# Type VIIC stern overhaul and Tube V launch

- What: Rebuilt the Type VIIC stern hull lines and appendages (steep deadwood cut-up, exposed centerline Tube V casing and skeg, propeller V-struts, Schraubenschutz propeller guards, rudder frame, A-frame stern wire post, and slotted deck texture) and wired functional astern launching from Tube V (`R` / `STR`) with dedicated stern ammo and HUD readout (`Stern V · 1/1`).
- Why: Owner noted the previous stern did not match the Type VIIC reference silhouette and lacked stern torpedo tube launch support.
- Where: `src/rendering/uboat/{typeVIIC,fittingsGeometry,uboatTextures,uboat}.ts`, `src/simulation/{types,config,torpedoes,navigation,simulation}.ts`, `src/core/input/{actions,keyBindings}.ts`, `src/ui/{helmController,touchHelm,format,hud}.ts`, `src/app/{controls,gameSession}.ts`, `src/gameplay/trainingScenario.ts`.
- Verified: `npm run check` and `npm run build` passed; live visual inspection of the stern geometry in a visible browser remains for owner review.
