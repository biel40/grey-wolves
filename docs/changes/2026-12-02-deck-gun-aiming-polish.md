# Deck gun aiming and sight polish

- What: Optical sight no longer blacked out by the gun's own sight tube (far near clip); view
  follows the ordered lay instantly with an orange actual-barrel marker; pointer-lock mouse aiming
  (first click captures, `Esc` releases); drags never fire, hover no longer moves the gun, clicks
  during pause are dropped; sensitivity scales 1/magnification; sight range stadia and 1° deflection
  ticks are now calibrated from the shell ballistics instead of decorative.
- Why: Owner reported odd deck-gun control and a very buggy sight.
- Where: `src/rendering/deckGunCamera.ts`, `Uboat.getDeckGunCameraPose`,
  `flatFireSuperelevationDeg` (`src/simulation/artilleryProjectiles.ts`),
  `src/ui/deckGunHud.ts` (`sightRangeMarks`), HUD view fields, `naval.css`, `deckGun.captureHint`
  (es/en/ca).
- Verified: `npm run check` (64 files, 517 tests passed) incl. new `unit/sightBallistics` and
  `integration/deckGunAiming`; `npm run build`. Browser: clear 2.5× sight with 5–30 hm stadia,
  drag aims without firing. Pointer lock and real mouse feel need the owner's manual check (the
  test pane cannot grant pointer lock).
- Learned: The old drag handler fired on every press, and hover-look moved the gun whenever the
  cursor crossed the canvas; stadia ignore wind and target height (flat fire).
