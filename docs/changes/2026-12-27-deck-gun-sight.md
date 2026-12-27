# Full-viewport deck gun sight

- What: the gun sight fills the viewport, with an opaque black surround and a compact gun plate.
- Why: the station layer reserved space for the command strip and the SVG surround was translucent.
- Where: `Hud`, `DeckGunPanel` and `naval.css`. The reticle and CSS aperture share one radius.
- Verified: deck gun integration tests passed. Headless Edge checked the isolated panel against
  white at ten viewport sizes. Installed PWA, native fullscreen and physical touch remain manual.
