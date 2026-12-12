# Type VIIC historical reference

Canonical configuration for the playable boat, its sources, and what is still uncertain. The
values in code live in `src/rendering/uboat/typeVIIC.ts`. Status: research done; the model
generator, PBR materials and Web Worker texture loader are **wired into the renderer**
(see [PROJECT_STATE](PROJECT_STATE.md)). The dev-only studio (`npm run dev`, then `/?uboatstudio`;
keys 1-9, 0, -, = pick a view) shows fixed orthographic and 3/4 views for reference comparison.

## Canonical boat and date

**U 96** (Germaniawerft, Kiel, werk 601; commissioned 14 Sep 1940; 7th Flotilla, St Nazaire),
as on its **4th patrol, 12 Apr – 22 May 1941**. It is a well-photographed early VIIC, and its
configuration on that patrol matches the owner's reference image (net cutter, wind deflector,
round vents in place of breakwaters).

## Verified facts used

| Item                      | Value                                                                                                                                                                           | Source                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Length o/a, pressure hull | 67.10 m, 50.50 m                                                                                                                                                                | uboat.net VIIC page                  |
| Beam o/a, pressure hull   | 6.20 m, 4.70 m                                                                                                                                                                  | uboat.net                            |
| Draught, height           | 4.74 m, 9.60 m                                                                                                                                                                  | uboat.net                            |
| Deck gun                  | 8.8 cm SK C/35, unshielded, forward of the tower                                                                                                                                | Wikipedia SK C/35                    |
| Flak                      | single 2 cm C/30 on the tower's aft platform                                                                                                                                    | Wikipedia Type VII / U 96            |
| Tower                     | Turm 0 (standard on early VIICs, 1940–42)                                                                                                                                       | AMP Type VII modifications           |
| Net cutter                | removal ordered 1 Mar 1941; U 96 still had it on 22 May 1941                                                                                                                    | AMP modifications                    |
| Breakwaters               | removed early on U 96; replaced by a curved line of 26 unpaired round vents                                                                                                     | AMP modifications, AMP vent patterns |
| Wind deflector            | fitted to U 96 by Apr 1941                                                                                                                                                      | AMP modifications                    |
| Group 2 boat (U 93–U 98)  | slat grill SG1, no mast antenna housing, coping at the front only, one long railing seat per side, no L-shaped rear aerial connectors, extra wires on the port aft jumping wire | AMP modifications                    |
| Jumping wires             | radio aerial, three porcelain insulators at each end                                                                                                                            | U-boat Archive VIIC manual           |
| Forward vents             | port T20/B16, starboard T21/B14                                                                                                                                                 | AMP vent patterns                    |
| Rear vents                | unbroken line of 25; rearmost almost circular                                                                                                                                   | AMP vent patterns                    |
| Exhaust outlet            | style 2 (oval above the rear vent line)                                                                                                                                         | AMP vent patterns                    |
| Bow vents                 | pattern B; 12 unpaired round vents above the upper doors; 3 port / 2 starboard by the stem                                                                                      | AMP vent patterns                    |
| Drainage area             | port side shorter than starboard; frames every 60 cm                                                                                                                            | AMP vent patterns                    |
| Upper colour              | Dunkelgrau 51 (RAL 7000) for U 96, Apr and Oct 1941 (author's educated guess)                                                                                                   | AMP colours                          |
| Lower hull                | Schiffsbodenfarbe III Grau (RAL 7016); **no boot-topping**                                                                                                                      | AMP colours (1940/41/44 regulations) |
| Deck                      | cheap wood treated with black Teerfirnis; weathers to charcoal, then brown; metal hatches black                                                                                 | AMP colours                          |
| Weathering                | rust streaks on saddle-tank tops and at the tower foot, salt streaks, soot aft of the exhausts, scum line                                                                       | AMP colours                          |

## Estimated, not verified

- Section fullness (Dec 2026 volume pass): fuller upper shoulders and a fuller saddle-tank bean
  (`UPPER_FULLNESS_TABLE`, `SADDLE_SECTION_EXPONENT`) give the boat its broad-backed look; length,
  beam, draught, deck width and the saddle-tank plan widths are unchanged. Midship section area
  27.52 to 27.85 m². Art-directed within the schematic tolerance, not measured from a drawing.

The [period Type VII C manual](https://www.uboatarchive.net/Manual/Manual.htm) documents four
forward tubes, one aft tube and outer doors swinging on a vertical axis towards amidships.
The game uses that layout and vertical-axis motion for the exterior shutters. Their outlines,
hinge placement and travel are approximations fitted to the procedural hull.

- Hull lines are fitted to the public-domain US Navy (DTMB) Type VIIC schematic on Wikimedia
  Commons (`Type_VIIC_U-boat_schematic_drawing.png`): plan half-breadths of the body and saddle
  tanks (`BODY_HALF_WIDTH_TABLE`, `SADDLE_WIDTH_TABLE`), aft keel rise, stem profile
  (`rakeShift`), deck gun about 3 m ahead of the bridge, Wintergarten centre, and stern gear
  stations. The scale was read off the drawing by hand (about ±0.1 m). It is a generic VIIC,
  so U 96 specifics still come from photographs.
- Saddle tanks run from about z -15.8 to +16.6 m, from the pressure-hull crown down to its
  centreline, with a gradual taper at both ends.
- Tower plan shape, hatches, bollards and the KDB are proportioned from photographs.
- The exact z positions of the vent groups. The counts are sourced; their stations are estimated.
- The medium vents above the drainage area run as a uniform, frame-aligned horizontal row of
  elongated stadium slots (`0.62 m` spacing); U 96 is not listed for this band in the AMP guide.
- The D/F loop sits to starboard. This comes from general VIIC references, not a U 96 photo.
- Bow form, compared against U 995 photographs (a VIIC/41, used only for the bow lines, not
  its late-war fittings): stem profile from the schematic (near-vertical top, convex forefoot;
  LOA unchanged), rounded ~0.1 m stem bar, widest bow breadth carried high with full rounded
  casing shoulders instead of a tumblehome wedge. Casing shoulders are estimated from photos.
- Turm 0 front rakes back ~0.75 m from casing to rim with slight tumblehome and a base flare
  (estimated from U 96 photographs).
- The anchor is on the starboard side, as in the owner's reference image, stowed in a dark
  hawse pocket and laid flush along the curved bow plating.
- Propeller diameter and pitch.
- The extra mid-height railing bar (ordered 3 Feb 1941) is assumed fitted.

## Deliberate omissions

- No camouflage. The Atlantic splinter scheme tried earlier has no support in U 96 photographs,
  the museum model or the box art.
- No conning-tower emblem (the green laughing sawfish was removed per owner direction, leaving plain
  weathered Dunkelgrau 51 steel).

## Disputed, chosen

- The war ensign is not modelled; the flagstaff is empty.
- The exhaust shroud (style 3), which U 96 received "at some stage", has no date, so it is left out.

## Weapons station blueprint

The 2D blueprint (`src/ui/typeVIICBlueprint.ts`) is drawn from the plans, not from the 3D
model; `tests/unit/typeVIICBlueprint.test.ts` pins where the two agree.

- Taken from the 3D model tables (DTMB schematic): length, keel line, stem rake, tower
  (`TOWER`), deck gun station, torpedo muzzles, stern gear.
- Taken from the plans, where they differ from the 3D model:
  - Casing sheer: the VII C Skizzenbuch plate 5 (Allgemeiner Bootseinteilungsplan), the DTMB
    schematic and a 1:250 profile plan all put the bow deck ~0.6–0.8 m above the midships deck
    and drop the stern casing ~0.6 m. `DECK_TABLE` raises the bow 1.6 m; **the 3D model is not
    changed** (open item for the owner).
  - Saddle-tank seam in profile (1:250 plan): z −19.3 to +20.6 m, lower seam ~0.9 m above the
    keel, pointed ends.
  - Periscopes: attack aft, sky forward, 2.1 m apart (manual: frames 44 and 47½; DTMB plan).
- Compartments: pressure-hull frames from the U-boat Archive VII C manual (bulkheads at 16½, 29,
  39, 50½, 63; spacing 0.6 m), frame 0 placed so the control room sits under the tower.
  Pressure-hull outline, spherical bulkheads and machinery from plate 5; keel 0.55 m (manual).
- Torpedo stowage: 6 reserves in the bow room (2 above, 4 below the floor plates) and two
  pressure-tight upper-deck containers fore and aft (manual stowage table, U-570 ONI report).
  The game counts all eight as bow reserve and has no stern reserve, so the stern-room spare is
  not drawn. Tube pairs are separated by 0.5 m in the section so each tube reads on its own.

## Sources

- uboat.net: Type VIIC, Type VIIC/41, U 96, U 995 pages.
- Wikimedia Commons: Type VIIC U-boat schematic drawing (US Navy, public domain).
- Wikipedia: Type VII submarine, German submarine U-96 (1940), 8.8 cm SK C/35, 2 cm Flak 30.
- naval-encyclopedia.com: Type VIIC class.
- Accurate Model Parts (hosted on uboatarchive.net, Modeling section): Type VII U-Boat
  Modifications; Kriegsmarine U-Boat Colours & Markings; Type VIIC Free-Flooding Vent Patterns.
- U-boat Archive: Type VII C manual (uboatarchive.net/Manual/Manual.htm), VII C Skizzenbuch
  plate 5 (uboatarchive.net/Manual/VIICSkizzenbuch.htm), U-570 ONI report
  (uboatarchive.net/U-570/U-570ONIReport.htm). Consulted only; no image is shipped.
