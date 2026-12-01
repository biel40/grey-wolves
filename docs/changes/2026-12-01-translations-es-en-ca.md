# Translations: Spanish, English and Catalan

- What: every player-facing text (title screen, pause menu, HUD, stations, chart, instruments,
  crew reports, Game Over, touch helm, boot/fatal/PWA messages) now comes from typed catalogs.
  Spanish is the default; English and Catalan are selectable in title-screen Options and stored.
- Why: owner request; new literals must be translated from now on (AGENTS rule 10).
- Where: `src/i18n/` (`t()`, `es.ts` source catalog, `en.ts`, `ca.ts`); `translateTree` in
  `src/ui/dom.ts`; label tables became getters (`STATIONS`, `ENGINE_ORDERS`, training scenario);
  `QUALITY_LABELS`/`LIGHTING_LABELS`/`CAMERA_MODE_LABELS` replaced by catalog keys
  (`cameraModeLabel`). Guide: [I18N](../I18N.md).
- Verified: `unit/i18n` (catalog parity, placeholders, keys used in code exist, hard-coded-text
  guard, pause menu built in es/ca/en); the existing suite runs in English via a setup file.
- Learned: modules with a local `t` variable (reports, instruments) import `t as tr`.
