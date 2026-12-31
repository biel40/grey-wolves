# Whitecaps stay put when the free camera moves

- What: large foam blobs no longer ring the camera or jump around while flying fast. Whitecaps are
  small, anchored to the sea and fade with distance.
- Why: owner report of odd waves in free roam while boosting with Shift.
- Root cause: the vertex shader normalised crest height by the amplitude of the waves the
  camera-following grid still displaced. Where only a faded remnant of the swell survived, it
  counted as a full crest.
- Where: `oceanResidualWaveSlope` (`oceanWaveGlsl.ts`) now returns the full-spectrum height; the
  crest is computed per pixel in `ocean.ts`.
- Verified: `npm run check` and `npm run build`; free-camera screenshots before and after on High.
  Owner to judge foam density in motion and from the bridge and periscope.
