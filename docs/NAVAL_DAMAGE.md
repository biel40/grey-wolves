# Naval structural damage, sinking and breakup

The G-class destroyer, the 1941 Tribal-class destroyer and the WWII merchant freighter
(`SS Northwood`) all use six watertight compartments from stern to bow
(`G_CLASS_DESTROYER_STRUCTURE`, `TRIBAL_CLASS_DESTROYER_STRUCTURE` and `MERCHANT_CARGO_STRUCTURE`
in `src/simulation/vesselClasses.ts`). Vessel classes opt in through a `structure` layout. Balance
lives in `DEFAULT_STRUCTURAL_DAMAGE_CONFIG` and `HULL_DYNAMICS_TUNING` in
[`src/simulation/config.ts`](../src/simulation/config.ts).

## What stalled the original wreck

The foundering countdown set the destroyer to `sunk` and stopped the structural updates,
including flooding. Its view continued to animate with the last flooding snapshot, a
countdown-derived pull and an independent 70 m depth cutoff. Wreck retention also started
on the countdown, before either half had to finish descending. Near the stern tip, the damage
radius could miss most of the adjacent girder. Two full hits could crush and flood the same
compartment while leaving that girder intact.

## Simulation and lifecycle

- Each compartment tracks integrity, flooding, buoyancy reserve, fire, breach sites and
  component health. Hit location drives damage spread, equipment loss and the girder load.
  Accumulated destruction transfers load to the adjacent joint. Bulkhead failure and water
  entering the open cut or exposed deck edges can flood neighbouring rooms within each body.
  Propulsion and steering degrade as machinery is damaged or flooded.
- Authoritative 5-state survival classification (`OPERATIONAL`, `DAMAGED`, `CRITICAL`, `DOOMED`,
  `SUNK`) is derived strictly from structural damage, equilibrium buoyancy projection, stability
  and girder integrity (`deriveStructuralMetrics` / `shipSurvivalStateOf`). An immobilized ship
  with positive reserve buoyancy remains `CRITICAL` and can stabilize, whereas `DOOMED` guarantees
  irreversible sinking without further hits (including single devastating amidships or under-keel
  torpedo hits on both freighters and destroyers).
- Contextual HUD (`src/ui/contactStatusModel.ts`, `src/ui/contactStatusHud.ts`) surfaces the
  observed contact's real survival status (`Hundimiento irreversible` when `DOOMED`) and physical
  cues without arcade HP bars, alongside deduplicated crew comms confirmations in `reports.ts`.
- `hullSinkingDynamics.ts` advances the connected hull or its two separate bodies on fixed
  simulation ticks. The bodies start separation at the same pose. Each then develops its
  own trim, list, drift and vertical speed from the water aboard. Excess water weight drives
  descent against drag. The shared bathymetry supplies the support points for seabed settling.
- The torpedo and ballistic shell sweeps test the current body poses and report hits in the
  original hull's model coordinates. A destroyer can take more hits as it founders. Once all
  exposed parts are submerged it counts as `sunk`. Its compartments and poses continue to
  update until both bodies settle on the seabed. The normal retention window starts then.
- A damaged hull with sufficient reserve can stay afloat. Classes without a structural layout
  continue to use their existing damage and foundering rules.

## Presentation

- The renderer interpolates the fixed-tick body poses. Wave rocking fades for each body as it
  submerges. Hull fittings, damage and emitters ride the body they belong to.
- Breaches remove actual triangles from hull and deck LODs. The aperture is an asymmetric,
  seeded polygon with subdivided torn rims; surrounding torpedo-breach plating buckles slightly
  inboard and darkens with blast charring, while its contour carries plate thickness, inward-folded
  petals, jagged teeth, partially detached hanging strips and recessed exposed interior ribs and
  stringers (`HULL_BREACH_STYLE` in `hullFracture.ts`). Smoldering breach cores use recessed
  irregular ember-rib clusters (`buildBreachEmberCluster`) rather than flat boxes.
- Each class has a simplified interior per compartment (`shipInteriors.ts`, specs next to the
  class geometry): shell liner, tank top, tween deck, deckhead, bulkheads, frames and beams, plus
  contents by kind (cargo holds, engine and boiler rooms, steering, accommodation, magazine,
  stores). Its faces point inboard, so they are culled from outside and the far side of the hull is
  never visible through a hole. `ShipInteriorView` enables only the compartments an opening,
  fracture or blown hatch exposes. It drops contents beyond `fittingsCullDistanceM` and cuts
  compartments with the hull when it breaks. Interiors are built once per class at ship load. Structural failure clips each LOD at a common jagged seam
  and adds exposed deck edges, frames and recessed interior faces. Fittings can warp or drop
  away. Rigging crossing the fracture is cut and attached to its own half.
- Intact meshes and common fracture geometry are reused. The view rebuilds the affected geometry
  on structural changes and reuses pooled debris and particles. Damage, deck fire, funnel
  exhaust, steam, bubbles and foam remain local to the relevant compartments or body.

## Reproduce in the dev sandbox

Open `?destroyer`, select `stern` and apply `Torpedo @ Section` twice at intensity `1`. The
first hit opens a breach. The second fails joint 0. `Surface View` and `Underwater View` place
Free Roam next to the selected compartment. The overlay shows compartment integrity, flooding
and buoyancy, girder state, and each body's depth, trim and seabed status. Reset the destroyer to
repeat the run.

A fixed-tick reproduction with two stern-tip hits one second apart at a flat 120 m seabed cleared
the waterline in about 53 simulated seconds and finished settling in about 78 simulated seconds.
The tests also cover one hit, separated hits, later projectile hits, a shallow seabed, 15/60/144
FPS scheduling, repeated scene-resource disposal and the merchant foundering path.

## Limits

Each ship supports one complete fracture and at most two main physical bodies. The model uses
compartment-level water transfer, a simplified collision envelope and sampled seabed support.
The merchant drives its pose, two-body catastrophic split (`#bodies[0]` / `#bodies[1]` along
`MERCHANT_BREAK_Z.fore` or `.aft`), fracture caps, interior exposure, funnel exhaust and
superstructure breakup from `HullMotionState` in gameplay (suppressing cosmetic keel splits unless
a structural joint actually fails), while keeping `SinkingController` / `BreakupController` for
cosmetic `?navalfx` previews; its torpedo and shell hits cut up to `MERCHANT_OPENINGS.max`
persistent openings into the struck hull section (`merchantShip.ts`). Extending sectional damage
to another class requires a compartment layout, configured collision dimensions and a view that can
expose its fracture geometry. Real-device frame cost and browser heap/GPU memory still need
profiling.
