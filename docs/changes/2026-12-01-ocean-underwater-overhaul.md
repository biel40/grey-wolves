# Ocean and underwater rendering overhaul

- What: Replaced uniform underwater `FOGMODE_EXP2`, camera-depth global light collapse, U-boat
  albedo depth-crushing and flat-alpha ocean underside with a centralized Beer-Lambert optical model
  shared across ocean, seabed, submarine, ships, debris, torpedoes and particles. Added live
  quality-tiered wave refraction RTT (`medium`/`high`), Snell's window + TIR on the underside,
  non-repetitive shallow caustics, continuous wave-coupled waterline meniscus split, analytical
  underwater sun rays and the `?oceantest` dev validation scene.
- Why: Submerged and sinking hulls lost severe visibility when observed underwater compared to
  surface views due to a 17× fog discontinuity, 48%+ global light drop on camera submersion,
  double/triple attenuation, and missing per-fragment optical path decomposition.
- Where: `src/rendering/oceanOptics.ts`, `oceanOpticsGlsl.ts`, `underwaterOpticsPlugin.ts`,
  `underwaterAtmospherePass.ts`, `ocean.ts`, `environment.ts`, `seabed.ts`, `gameRenderer.ts`,
  `uboatMaterials.ts`, `merchantShip.ts`, `destroyerShip.ts`, `torpedoRenderer.ts`, `wake.ts`,
  `underwaterParticles.ts`, `src/gameplay/oceanValidationScenario.ts`, `src/ui/oceanTestPanel.ts`.
- Verified: `npm run check` and `npm run build` passed; new unit (`oceanOptics.test.ts`) and
  integration (`oceanOverhaul.test.ts`) tests green. Live WebGL visual/FPS check in a visible
  browser (`?oceantest&debug`) remains for owner review (Chrome remote debugging unavailable).
- Learned: Babylon `MaterialPluginBase` invokes `getCustomCode()` inside `super()` before subclass
  private fields initialize; inspect `this._material` rather than private fields there.
