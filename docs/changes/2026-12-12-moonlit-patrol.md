# Moonlit sandbox patrol

- The sandbox now opens under the same moonlight as the title at the owner's request.
  A URL override or manual lighting choice still takes precedence.
- `TRAINING_SCENARIO.initialLighting` sets the default in `GameApp`. The night preset
  enables the shared sky and ocean reflection while retaining underwater rendering.
- Verified the initial patrol view in the browser. The menu integration test covers
  entering the sandbox and switching away from night and back.
