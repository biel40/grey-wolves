# Recorded submarine audio

- What: licensed recordings now cover dive initiation, flooding and blowing, propulsion,
  ambience and pressure. Ballast flow, immersion, shaft speed and pressure bands drive the mix.
- Where: `GameAudio`, the session listener, and the [production audio credits](../../public/AUDIO_CREDITS.md).
- Budget: 14 mono MP3s total 715 kB and decode to approximately 16.9 MB at 48 kHz. Decoded buffers
  persist across patrol restarts. Fixed layer slots fade and release silent sources.
- Verified: production build and 403 tests passed. The browser started an alarm dive offline and
  decoded the flood and blow recordings with the preview server stopped. All seven loop seams
  passed a sample-level check. Listening on speakers and mobile performance still need review.
