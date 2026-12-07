# 2026-12-06 — Naval Combat & Submarine Damage Overhaul

- **10-subsystem submarine damage model** (`src/simulation/submarineDamage.ts`, `config.ts`,
  `pressure.ts`, `navigation.ts`, `torpedoes.ts`): centralized `pressureHull`, `watertightness`,
  `dieselEngines`, `electricMotors`, `batteries`, `rudders`, `periscopes`, `hydrophones`,
  `torpedoTubes`, and `electricalSystems` with four operational states (`operational`, `damaged`,
  `critical`, `inoperative`). Affects surfaced/submerged propulsion independently, steering,
  ballast/hydroplanes, bilge pumps, torpedo shutters/launching, periscope operation, hydrophone
  efficiency, and configurable hydrostatic pressure safety margins while preserving intact Type
  VIIC depth limits (150–194 m).
- **Artillery collision & near-miss overhaul** (`shipHitGeometry.ts`, `artilleryProjectiles.ts`,
  `navalArtillery.ts`, `artilleryFx.ts`, `gameRenderer.ts`): exact outward hit surface normals,
  direct hull vs external element classification, close water near-miss shock resolution
  (`near-miss-water`), damped hull shudder, and HUD instrument shock/flicker feedback.
- **Independent depth-charge entities & 3D presentation** (`depthCharges.ts`, `navalAiConfig.ts`,
  `depthChargeRenderer.ts`, `gameRenderer.ts`): full `DEPLOYED` → `SUBMERGED` → `ACTIVE` →
  `DETONATED` → `REMOVED` lifecycle from stern rails and K-gun throwers, pooled thin-instanced 3D
  Mk VII drums with sinking bubble trails, water-entry splashes, 3D concussion subsystem damage,
  and temporary underwater blast turbidity/visibility alteration.
- **Destroyer ASW `REEVALUATING` state** (`vesselEvents.ts`, `vesselFsm.ts`, `vesselAi.ts`,
  `navalDetection.ts`): post-attack reevaluation phase clearing ASDIC wake turbulence (plus
  detonation bubble-wake sonar masking) so the player has authentic evasion windows.
- **Spatial combat audio & pending asset slots** (`navalImpactRegistry.ts`, `gameAudio.ts`,
  `docs/ASSETS.md`): independent categories for shell metal/water impacts, near-miss blasts,
  underwater explosions, structural resonance, hull creaks, critical alarms, depth-charge
  deployment/splash, plus silent prepared slots for pending CC0/CC-BY recordings (`water-ingress`,
  `electrical-fault`, `depth-charge-drop`, `component-vibration`).
- **HUD alerts, damage panel & dev sandbox** (`combatNotifications.ts`, `hud.ts`,
  `stationPanels.ts`, `naval.css`, `es/en/ca.ts`, `navalAiDebug.ts`, `navalAiDebugPanel.ts`):
  priority-grouped, rate-limited multilingual tactical notifications (`es`/`en`/`ca`), full
  10-subsystem damage control card, and reproducible dev sandbox commands (`?aidebug`).
