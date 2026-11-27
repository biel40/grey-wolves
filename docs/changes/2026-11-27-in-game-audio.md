# In-game audio

- What: Music, Atlantic ambience and dive effects play from local MP3s. The pause menu has
  persistent master volume and mute controls.
- Why: The owner requested playback and sound options for the audio library.
- Where: `src/audio/`, `src/app/`, `src/ui/pauseMenu.ts`, `public/assets/audio/` and
  [offline precaching](../PWA.md).
- Verified: Production build precaches all nine MP3s. Browser preview retained volume and mute
  on restart, loaded the surface and dive cues, and loaded startup and alarm-dive MP3s after the
  preview server stopped. Manual listening can confirm mix balance and loop seams.
