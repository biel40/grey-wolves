# Brief summary

Condensed from the [design and technical brief](GREY_WOLVES_Game_Design_Technical_Brief.pdf)
(v0.1, 26 Nov 2026, Spanish). Read the PDF only to settle a dispute; record new owner decisions in
[DECISIONS](DECISIONS.md), not here.

## Product

GREY WOLVES is a lightweight 3D naval simulator set in WWII, inspired by Silent Hunter II/III.
Web-first (PWA), with later mobile (Capacitor) and desktop (Tauri 2) adaptations.

**Confirmed:** _accessible simulation_ — tactical depth and a sense of command without demanding
complex naval procedures. ZEROED is a reference for distribution and development quality, not a
technical dependency; its assets need a licence review before any reuse.

## Pillars

- Visual and audio authenticity without unnecessary operational complexity.
- Sense of weight: acceleration, turning and diving are gradual, never instant.
- Tension and reading the environment: limited information, understandable decisions, clear feedback.
- Accessibility: aids on by default; extra depth optional in later versions.

## Core loop

Briefing → navigation → detection → approach → fictional combat → evasion → debrief.
The player commands one submarine; the crew is abstracted.

## First mission

"Primer contacto" (proposed): fictional Atlantic, daylight, moderate sea, one AI merchant.
Teaches movement, camera and observation. Combat and win/lose conditions come in a later
milestone. No world map or campaign.

## Systems scope

- **Navigation:** heading, ordered/actual speed, ordered/actual depth, surfaced/submerged.
- **Detection:** visibility and game contacts; hydrophone and escorts later.
- **Combat:** abstract entities and damage, visual effects, gameplay reload. No real weapon procedures.
- **Progression (future):** patrols, resources, damage, reports, unlocks. No economy or accounts in
  the first prototype.

## Stations

- **External camera:** orbital follow camera with zoom.
- **Periscope:** immersive view with reticle and zoom, only inside a valid depth band.
- **Tactical chart, hydrophone:** future stations.

## Art and audio

- Sober Atlantic: grey-blue, dark steel, haze, wide horizon, natural light; period-inspired
  instruments without ornament. Placeholder boat until a licensed GLB.
- Audio: legitimate recordings/libraries only (sea, engine, machinery, ambience), with recorded
  origin, author and licence; can be disabled, volume persists, unlocked by user interaction.

## Technical targets

60 FPS on PC, ≥30 FPS stable on modest phones; offline training scenario; HTTPS PWA.
Roadmap and milestone scope: [ROADMAP](ROADMAP.md).
