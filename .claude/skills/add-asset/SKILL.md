---
name: add-asset
description: Add an external asset (GLB model, texture, audio, font, icon) to GREY WOLVES with licence registration and offline-safe loading. Use when asked to add, replace or import a model, sound, texture or font, e.g. "replace the placeholder submarine with a GLB" or "add sea ambience".
---

# Add an asset

Hard rules (AGENTS.md): no asset is committed before it is recorded in `docs/ASSETS.md`; no
remote/CDN URLs (AC-06); no ZEROED or third-party assets without a licence review.

## 1. Before touching files

- Confirm the milestone authorizes it (`docs/PROJECT_STATE.md`). Audio is M4.
- Get from the owner (or the source page) origin URL, author and licence. If the licence is
  unclear, missing or non-commercial-only, stop and ask. Never guess a licence.
- Prefer CC0 / project-owned. CC-BY needs an attribution line in `docs/ASSETS.md`.

## 2. Register first

Add a row to the table in `docs/ASSETS.md`: asset, path, origin, author, licence, notes
(size, any modification). Remove or update the row of a placeholder it replaces.

## 3. Place and load

- Files go under `public/assets/<kind>/` so they are served locally. Precache only covers the
  extensions in `workbox.globPatterns` (`vite.config.ts`); add the new one (`glb`, `ogg`, `ktx2`…)
  and check `maximumFileSizeToCacheInBytes`, or the scenario breaks offline.
- Loading code lives in `src/rendering/` (models, textures) or `src/audio/` (sound, when M4 starts).
  Use Babylon deep imports (e.g. `@babylonjs/loaders/glTF/2.0`), never the barrel.
- Keep the procedural placeholder as fallback if loading fails, and dispose loaded resources in
  the session's `dispose()` (AC-05).
- Budget: note the file size and any draw-call change in the change note (`docs/PERFORMANCE.md`).

## 4. Validate

- `npm run check` (the AC-06 test rejects remote URLs and `fetch` in `src/`).
- `npm run build`, then the offline procedure in `docs/PWA.md`.
- Add a change note in `docs/changes/` and update `docs/PROJECT_STATE.md` if a limitation is gone.
