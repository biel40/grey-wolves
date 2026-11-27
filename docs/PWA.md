# PWA

Config: `vite.config.ts` (`VitePWA`); registration: `src/main.ts` + `src/ui/pwaUpdate.ts`.

- Manifest, provisional icons (`npm run icons`), Workbox precache with per-file revisions and
  `cleanupOutdatedCaches`.
- `registerType: 'prompt'`: a waiting service worker is offered through a "Reload" toast, never
  activated silently.
- The service worker is registered only in production builds.
- The training scenario must work offline with no network calls (AC-06).

## Test procedure

1. `npm run build && npm run preview` (http://localhost:4173).
2. Load once online, then reload offline (DevTools → Network → Offline): the scene must start.
3. Change any source, rebuild, reload the open tab: the update toast must appear.

## Status

Offline reload verified on `preview`. **Installability not verified** — requires a real HTTPS
deployment, which needs the owner's authorization.
