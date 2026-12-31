# Audio

## German command voices

The temporary [recordings](ASSETS.md#recorded-submarine-audio) stay in German in every UI language.
The effects slider controls them. The captain and the filtered intercom use the same speaker.
Keyboard, touch and instrument orders are checked against the resulting simulation state.
Changing the camera, automatic course corrections and blocked launches do not trigger dialogue.
Only the latest waiting order is kept. An alarm dive takes priority over launch calls and routine
orders. Holding a control suppresses consecutive repeats.

Replace individual clips under `public/assets/audio/sfx/voices/de/` using the cue names in
[`commandVoice.ts`](../src/audio/commandVoice.ts). Register new sources in [ASSETS](ASSETS.md)
and update the [audio credits](../public/AUDIO_CREDITS.md). Rebuild to refresh offline copies.
Absent clips are skipped. Mix settings live in `COMMAND_VOICE_MIX`.

## Submarine and environmental audio

- The first click, tap or key press unlocks audio. Leaving surfaced trim on a dive triggers the
  recorded horn and hatch. The valve and flooding bed follow increasing main ballast. Surfacing
  can begin on the planes, with the separate compressed-air bed entering as the tanks empty.
  Reversals fade the previous maneuver's sounds.
- Hull immersion and camera water blend crossfade wind and waves into submerged ambience. Exterior,
  interior and periscope stations shape the level and low-pass differently. Diesel and electric
  loops sound only while their shafts turn (silent at all stop and while coasting): they fade in
  as the shafts spin up, follow the revolutions in level and pitch, and fade out as they spin
  down, without restarting (`engineMix`). The motor-start cue plays when submerged shafts begin to
  turn; shaft wash needs immersion; flow past the hull lifts the water ambience with speed.
  No recorded diesel start/stop, rudder gear or wave-slap assets exist yet (fades stand in).
- The diesel bed carries a stereo edit of the same recording. The two sides drift by one
  firing per loop. Above the playback floor the reference side follows three firings per
  revolution, from the six-cylinder four-stroke layout in the
  [Type VIIC manual, section III 1](https://www.uboatarchive.net/Manual/Manual.htm).
  The electric drive has a separate filtered motor layer. Ordering more rpm brings out
  these details while stopping or reversing softens them until the shafts pick up again.
  Both are reconstructions from [licensed recordings](ASSETS.md), not recordings of U 96.
- Recorded hull creaks begin at the pressure simulation's warning band and become heavier and more
  frequent in higher bands. A surface waterline crossing alone does not trigger a creak.
  Source and license details are in the [submarine audio credits](../public/AUDIO_CREDITS.md).
- Naval cues are spatial: explosion, falling water, secondary splashes, steam, final plunge and
  metal groans (the hull creak, pitched down) play at their world position with inverse-distance
  attenuation, air absorption, a speed-of-sound delay (faster with the camera underwater) and the
  camera's underwater low-pass; fire crackle and escaping-air loops follow the strongest source.
  All cues use recorded local `.mp3` assets (tuned in `NAVAL_AUDIO`); optional slots awaiting
  recordings (`NAVAL_EXTRA_AUDIO_CUES`, `UI_AUDIO_CUES`) stay silently disabled with zero synthesis.
- Torpedo tube and launch cues use ten separately preloaded local PD / CC BY 4.0 recordings
  (`public/assets/audio/sfx/torpedo/`, manifest in [ASSETS](ASSETS.md#torpedo-tube--launch-audio-manifest)):
  unlock, door opening, open complete, launch impact, underwater turbulence, continuous looping
  torpedo propulsion attached to each moving torpedo's tail, undersea launch transient,
  interior resonance, door closing and close complete.
  Spatial emitters attach to each tube muzzle / torpedo with distance attenuation, deduplication,
  clean disposal and perspective-aware filtering (`underwater`, `aboveWater` and hull-conducted
  `interior` station listening).
- The patrol score is the owner's soundtrack ([ASSETS](ASSETS.md#soundtrack)), streamed on media
  elements by `PatrolMusic` with crossfades. `MusicDirector` (pure, real time, unpaused) picks a
  mood each frame, strongest first: submarine lost → hull overstressed → ship mortally hit → destroyer
  combat ("Goliath", while a live destroyer engages or hunts the boat) → torpedo
  running → alarm dive → dive from the surface → periscope contact → tube doors open → closing on a
  ship → calm (surface or submerged). One-off cues hold for a while; sustained ones let go only
  after a release time. Calm and tension pools rotate track by track. Pausing freezes the score,
  except the loss elegy under the Game Over dossier. Thresholds: `MUSIC_DIRECTOR`, moods and
  tracks: `MUSIC_MOODS` / `SOUNDTRACK` in `src/audio/audioConfig.ts`.
- The title screen plays "Legionnaire"; opening **Credits** crossfades to "Age of Wonder" and back.
- **Audio** in the pause menu provides master, music, effects and ambience volume controls plus
  mute. Preferences persist locally across restarts and reloads. Pausing or hiding the tab suspends playback.
- The MP3s are [bundled locally](ASSETS.md#audio-library). Effects and menu music are precached
  in production; the patrol soundtrack streams and is skipped silently offline.
