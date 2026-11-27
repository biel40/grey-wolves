# Roadmap

Each milestone needs verifiable acceptance criteria before scope grows, and starts only when the
owner authorizes it. Current status: [PROJECT_STATE](PROJECT_STATE.md#milestones).
Scope for M2–M6 is a provisional outline from the brief's systems list; confirm it against the
[brief PDF](GREY_WOLVES_Game_Design_Technical_Brief.pdf) when a milestone is authorized.

## M0

**Foundation.** Strict TS, Vitest (+coverage, happy-dom), oxlint, Prettier, vite-plugin-pwa
(manifest, provisional icons, versioned precache, prompt-to-update), scripts.

## M1

**Basic navigation.** Training scene with ocean, sky, fog, placeholder submarine, external camera,
HUD, keyboard + touch helm, pause menu, restart. Criteria and evidence: [M1](milestones/M1.md).

Out of M1 (do not build without authorization): full periscope, combat, convoys, 3D interior,
campaign, multiplayer, login, store, native packaging, photorealistic ocean, audio, settings persistence.

## M2

**Ocean & periscope.** Better ocean; periscope station with reticle and zoom, usable only inside
the configured depth band (`periscopeDepthMinM..periscopeDepthMaxM`).

## M3

**First contact & fictional combat.** "Primer contacto" mission: one AI merchant, visibility-based
detection, abstract combat and damage, win/lose conditions. See [brief](BRIEF.md#first-mission).

## M4

**HUD, sound & PWA alpha.** Audio (licensed, disableable, persistent volume), HUD polish, PWA
alpha verified on HTTPS.

## M5

**Extended simulation.** Hydrophone, escorts, patrols, resources, damage, reports.

## M6

**Native adaptation.** Capacitor (mobile) and Tauri 2 (desktop).
