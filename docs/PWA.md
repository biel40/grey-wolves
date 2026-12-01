# PWA

Config: `vite.config.ts` (`VitePWA`); registration: `src/main.ts` + `src/ui/pwaUpdate.ts`.

- Manifest, provisional icons (`npm run icons`), Workbox precache with per-file revisions and
  `cleanupOutdatedCaches`.
- `registerType: 'prompt'`: a waiting service worker is offered through a "Reload" toast, never
  activated silently.
- The service worker is registered only in production builds.
- The training scenario must work offline with no network calls (AC-06).
- Local [sound effects](ASSETS.md#audio-library), the two menu tracks and the downloadable audio
  credits are precached for offline use. The patrol [soundtrack](ASSETS.md#soundtrack) (≈73 MB)
  streams; offline the patrol plays on without it.

## Test procedure

1. `npm run build && npm run preview` (http://localhost:4173).
2. Load once online and wait for the service worker to finish installing. Reload offline
   (DevTools → Network → Offline) and confirm the scene starts.
3. Interact with the game to unlock audio. Confirm that menu music and ambience play offline, that
   submerging changes the ambience, and that the loops repeat without a distracting seam.
4. Change any source, rebuild, reload the open tab: the update toast must appear.

## Status

Offline reload and loading of startup and alarm-dive MP3s verified on `preview`.
**Installability not verified** — requires a real HTTPS deployment, which needs the owner's
authorization.
