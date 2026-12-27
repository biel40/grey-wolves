# Wolfpack mission, phase 1

- **What** Second [mission](../MISSIONS.md#wolfpack-north-atlantic-16-march-1943-2315): a night attack
  on a 42-merchant convoy with eight escorts, with its own Atlantic night and mission tabs.
- **Why** Owner request. It is the base for later pack tactics, aircraft and radio phases.
- **Where** `WOLFPACK_CONFIG`, `src/gameplay/wolfpack.ts` and `missionRun.ts` (rules),
  `navalGroups.ts` (escort reserve, recall, stragglers), `convoyLod.ts` and `fleetRenderer.ts`
  (distant ships), `atlanticNight` in `lighting.ts`. `collectRefractionMeshes` in `ocean.ts`
  also speeds up the other missions on medium and high quality.
- **Verified** `npm run check` and `npm run build`. A simulated patrol sinks two ships with real
  torpedoes and escapes. Surface, periscope, close and underwater views were inspected in headless
  Brave ([figures](../PERFORMANCE.md#measurements)). Balance, sound and phones need the owner.
- **Learned** Babylon hooks `push` on a render target's `renderList`. Refilling it that way each
  frame marked the lights of every mesh as dirty and took most of the CPU frame.
