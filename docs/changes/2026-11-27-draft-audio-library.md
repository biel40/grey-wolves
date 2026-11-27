# Draft audio library

- What: Three original music cues and six synthesized effects for a WWII submarine simulator,
  delivered as stereo MP3s for review.
- Why: The owner requested cinematic orchestral music with military-style choir and effects for
  Atlantic patrols and submersion.
- Where: `assets/audio/` and the [asset registry](../ASSETS.md#draft-audio-library).
- Verified: FFprobe identified all nine files as stereo MP3s at 44.1 kHz. FFmpeg decoded the
  6.08 MB library without errors, with true peaks below −2 dBTP. Browser playback and ambience
  looping will be checked during M4 integration.
