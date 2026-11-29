# Torpedo impact marks at the waterline

- Scorch stays on the struck hull section through listing, breakup and sinking. Submerged scorch
  fades into view as the camera enters the water and uses the existing scene lighting and fog.
- Babylon's distance sort could blend a submerged scorch over the ocean because the transparent
  surface left no depth for the scorch to test against. The scorch now draws before the ocean and
  clips against the same moving surface used by the ocean shader.
- The shared surface math lives in `src/rendering/oceanWaveGlsl.ts`. The merchant scorch material
  keeps its hull depth test, alpha texture and fleet-owned lifecycle.
- Headless WebGL 2 pixel checks covered a rough crest and trough, a blast dome, and cameras above
  and below water. Integration tests covered attachment, draw order, sinking, reset and disposal.
