# German command voices

- Temporary [German recordings](../ASSETS.md#recorded-submarine-audio) respond to the player's
  helm and station orders in every UI language. No Silent Hunter III recordings are included.
- `GameSession` passes accepted commands through `commandVoice` to the existing effects mixer.
  The 36 local MP3s (740,215 bytes) use the current offline cache rules and add no draw calls.
- See [audio](../AUDIO.md#german-command-voices) for replacement and playback behaviour.
- Verified with `npm run check` (1,115 passed) and `npm run build`. All 36 MP3s decoded,
  matched their local preview responses and appeared in the precache. In-game volume against
  machinery and a browser reload offline remain for manual review.
