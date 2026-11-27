# Manual periscope control and continuous mast shafts

- What: Fixed both periscope meshes so their lower shafts stay seated inside the tower standards across full extension (eliminating the floating/cut-off gap), and replaced automatic depth-based periscope raising with manual control (`P`, clickable HUD chip, touch `PER` button) backed by simulation state.
- Why: Owner reported the raised periscope appeared cut off and requested manual activation/deactivation.
- Where: `src/rendering/uboat/fittingsGeometry.ts`, `src/rendering/uboat/uboat.ts`, `src/rendering/coordinates.ts`, `src/simulation/{types,config,navigation}.ts`, `src/core/input/{actions,keyBindings}.ts`, `src/ui/{helmController,format,hud,touchHelm}.ts`, `src/app/{controls,gameSession}.ts`, `src/style.css`.
- Verified: `npm run check` and `npm run build` passed; visual inspection of the raised/retracted mast in a live browser remains for owner review.
- Learned: Animated parts that translate vertically out of a housing must extend below local `y = 0` by at least their travel distance plus overlap margin so no gap opens at full extension.
