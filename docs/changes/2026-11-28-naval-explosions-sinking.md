# Naval explosions and sinking

- What: Torpedo impacts now raise a layered explosion (flash light and sea glow, thin-instanced
  shader water column, thrown-water fringe with secondary splashes, mist, fireball, smoke, debris,
  underwater bubbles, ocean-shader foam/shock ring/ripples). Ships sink through a seeded,
  continuous presentation (AFLOAT → DAMAGED → UNSTABLE → SINKING → SUBMERGED; bow first, stern
  first, even keel or capsize) with persistent smoke, fire, steam, bubbles and hull foam, plus
  spatial synthesized sounds. Seven ship presentation profiles; dev-only sandbox at `?navalfx`.
- Why: Owner brief "Dynamic Naval Explosion & Sinking System".
- Where: `src/rendering/naval/` (new), `src/rendering/ships/{merchantShip,fleetRenderer}.ts`,
  `src/rendering/{ocean,gameRenderer,torpedoRenderer,cameraRig,freeRoamCamera,quality}.ts`,
  `src/audio/{navalSynth,gameAudio,audioConfig}.ts`, `src/app/{gameSession,gameApp}.ts`,
  `src/main.ts`, `src/ui/{navalSandboxPanel.ts,navalSandboxPanel.css,debugOverlay.ts}`.
  The old cylinder/sphere impact VFX and sphere smoke/fire were removed.
- Verified: typecheck, lint (0 errors) and the full suite (24 files / 210 tests) passed;
  `npm run build` passed and the bundle contains no sandbox code, CSS or precache entry.
  Browser check in a hidden pane (~1 FPS): explosion layers, foam, smoke, full bow-first and
  even-keel sinkings and the wreck seen from below. Owner to judge look, audio and FPS at 60 FPS.
- Learned: tree-shaken Babylon 9 ships thin-instance stubs until
  `@babylonjs/core/Meshes/thinInstanceMesh` is imported for its side effect. Babylon draws
  particles before transparent meshes in a group, so effects over the ocean need group 1.
