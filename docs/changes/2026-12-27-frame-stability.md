# Frame stability

- Removed the intermittent menu storm light and its ocean flash after reports of whole-frame flicker.
- RenderEngine coalesces temporary viewport changes before drawing. The underwater, lens and
  periscope passes wait for shader readiness and use a single input target each.
- Checked the WebGL patrol and periscope at high quality in the in-app browser on a Radeon
  RX 9070 XT. At 1920×1080 both sampled 60 FPS and 16.7 ms average, with a 33.4 ms peak
  during startup. This is a spot check. Review prolonged play and other GPUs separately.
- Regression tests cover idle light intensity, shader readiness and temporary viewport sizes.
