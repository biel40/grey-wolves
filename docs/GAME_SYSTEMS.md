# Game systems

Observable behaviour per system. Numbers live in code: simulation limits and rates in
`src/simulation/config.ts`, helm steps and key repeat in `src/ui/helmController.ts`
(`DEFAULT_HELM_SETTINGS`). Do not copy values here.

## Navigation

- The player orders heading, speed and depth; the boat eases toward each order (sense of weight),
  never jumps, and never exceeds configured limits.
- Submerged top speed is lower than surfaced top speed. Dive state (`DiveState`: surfaced, diving,
  surfacing, periscope, submerged) is derived from depth and ordered depth (`getDiveState`).
- The helm always answers, even at very low speed (accessibility aid).
- The periscope mast is raised and lowered manually (`P`, HUD toggle chip, or touch `PER`) and
  eases smoothly at the configured rate (`periscopeExtendRatePerS`).
- Outer bow torpedo doors toggle manually (`G`, HUD chip, or touch `TUB`) through `CLOSED`,
  `OPENING`, `OPEN` and `CLOSING` without overlapping reversals; `T` launches a test torpedo
  only while `OPEN`, spawning an underwater projectile with wake/impact effects against surface ships.
- Pause freezes the simulation; a hidden tab pauses automatically.

## Controls

Keyboard bindings are reconfigurable (`KeyBindings`, keyed by `KeyboardEvent.code` with a `key`
fallback; defaults in `src/core/input/keyBindings.ts`). Player-facing table: [README](../README.md#controls).

- Held helm keys repeat after a delay, deterministically per tick.
- Input is ignored while a UI control has focus; held keys are released on blur and visibility change.
- Touch devices (`pointer: coarse`) get an on-screen helm that emits the same semantic actions.
- Gamepad: not implemented (later).

## Camera

- External follow camera modes (`orbit` and `chase`, switched with `V`) plus an independent 3D
  Free Roam observation camera toggled with `C` (restores the previous follow mode on exit).
- External follow: mouse/touch drag orbits, wheel/pinch zooms.
- Free Roam: `WASD` camera-relative movement, `Q`/`E` descend/ascend, mouse look (pointer lock
  with drag fallback), `Shift`/`Ctrl` fast/precision pace, wheel adjusts base speed, unrestricted
  above and below water with surface/underwater atmosphere switching; submarine helm inputs are
  isolated while the submarine keeps running.
- Periscope (M2) and tactical chart / hydrophone (later) are future stations.

## HUD

- Shows heading, speed (knots), depth, dive state, periscope toggle, torpedo door state/toggle,
  remaining test torpedoes, camera mode (plus Free Roam pace), pause, and contextual key hints.
- Shows the ordered value with an `ORD` label while it differs from the actual value.
- Never relies on colour alone; scales with `clamp()` and respects safe areas.
- Writes to the DOM only when a displayed value changes.
- Pause menu: resume, restart scenario, display settings (graphics quality `low`/`medium`/`high`
  and lighting `day`/`overcast`/`sunset`/`night`), controls. Debug overlay with `` ` `` or `?debug`.

## Art direction

Sober Atlantic: grey-blue, dark steel, haze, wide horizon, natural light; period-inspired
instruments without ornament. Lighting presets live in `src/rendering/lighting.ts` (`day`,
`overcast`, `sunset`, `night`) and graphics profiles in `src/rendering/quality.ts`. The displaced
ocean shares its 5-wave spectrum with hull buoyancy and stays translucent enough to read a
submerged boat from the external camera; the hull wets with clear-coat sheen and darkens with depth.

## Audio

Not implemented (M4). Rules: [brief](BRIEF.md#art-and-audio), registry: [ASSETS](ASSETS.md).
