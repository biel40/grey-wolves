# Royal Navy destroyers

## Identification

At periscope range, the G class has a compact bridge, four single guns and two banks of tubes.
The longer Tribal has a stepped bridge, broad forward funnel, shorter aft funnel, twin mounts
and one bank of tubes. Up close, the three detail levels progressively reveal boats, rigging,
deck fittings and open gun shields. Plate seams, rust below scuttles, soot and a damp waterline
break up the grey paint. Both sides carry the ship's own pennant number.
The gun pivots and depth-charge rails follow the weapon layouts in `vesselClasses.ts`.

The Happy Times escorts are Griffin H31 and Cossack G03. The two patrol ships use the G
class with Greyhound H05 and Garland H37 markings. J class was a visual reference only.

## Historical sources

The [G](https://uboat.net/allies/warships/class.html?ID=15&navy=HMS) and
[Tribal](https://www.uboat.net/allies/warships/class.html?ID=1&navy=HMS) class lists informed
overall dimensions, armament and pennant numbers. The [Cossack Association](https://hms-cossack.co.uk/1938-1941/about/)
records G03 for the 1941 period. Royal Navy photographs of
[Griffin](https://commons.wikimedia.org/wiki/File:HMS_Griffin_%28H31%29_IWM_FL_013646.jpg) and
[Cossack](https://commons.wikimedia.org/wiki/File:HMS_Cossack.jpg) informed the silhouettes.
Paint patterns, weathering and small fittings are interpretations. The game ships no reference images.

## Visual audit and integration

The Type VIIC and freighter establish scale through curved sections, fitted equipment and
surface wear. The original destroyer bridges used large flat boxes with uninterrupted window
strips. Mirrored hull coordinates reversed the lettering on one side and distorted the scuttles.
Each class now has its own hull offsets, bridge plan, funnel proportions and weapon layout.
The hull painter measures details in metres and reserves a separate area for each side.

- The visual waterline and local axes match the [navigation and weapon data](../src/simulation/vesselClasses.ts).
  The simulation retains its collision envelopes, sensor positions and damage sections.
- The [camera](../src/rendering/cameraCollision/vesselShapes.ts) uses simple volumes around
  major fittings. Smoke follows the raked funnel mouths. The barrel mesh and muzzle share a
  trunnion and recoil transform. [Artillery](NAVAL_ARTILLERY.md) controls firing.
- The same section profile locates plating, local damage and fracture faces. Each vessel owns
  its editable meshes for [breaches and breakup](NAVAL_DAMAGE.md). Only matching rigid parts
  share instances. See [static mesh budgets](PERFORMANCE.md#budget).
