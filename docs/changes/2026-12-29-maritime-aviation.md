# Maritime aviation

- What: [Free patrol and Wolfpack](../MISSIONS.md#maritime-aviation) gain four maritime aircraft,
  limited sensor tracks, ASW attacks, air reports and a dawn transition on extended missions.
- Why: give the captain a reason to watch the sky and choose when to risk surfacing.
- Where: `src/simulation/aviation*.ts`, `src/rendering/aviation/`, scenario options, chart and mixer.
  Each distant aircraft uses one mesh. Close views add two or four propeller meshes. Both
  [recorded engine loops](../ASSETS.md#audio-library) together add 225,832 bytes before packaging.
- Verified: `npm run check` passed (1,067 tests), including a Wolfpack victory with both sides
  airborne. Inspected all four models in WebGL. `npm run build` succeeded with a chunk size
  warning. Both engine recordings are precached. The production preview started a patrol
  after the server stopped. Mobile frame time, offline audio and patrol pacing need playtesting.
