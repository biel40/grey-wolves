# Type VII C blueprint in the weapons station

- What: The weapons station's generic ellipse schematic is replaced by a technical blueprint of
  the Type VII C (U 96, 1941): starboard elevation and an aligned longitudinal section of the
  compartments, beige linework on olive drab, with the tube, door and reserve indicators in a
  separate live layer (plates I–V, reload slide-in, launch run-out, disabled bore).
- Why: Owner request for a historically faithful submarine in the weapons interface, based on
  the U-boat Archive manual, Skizzenbuch and U-570 report. Weapon mechanics unchanged.
- Where: `src/ui/typeVIICBlueprint.ts` (new), `WeaponsPanel` in `src/ui/stationPanels.ts`,
  `.blueprint` rules in `src/ui/naval.css` (old `.schematic .tube/.door` rules removed),
  `weapons.blueprint.*` / `weapons.room.*` keys in es/en/ca,
  `tests/unit/typeVIICBlueprint.test.ts` (12 tests),
  [TYPE_VIIC_REFERENCE](../TYPE_VIIC_REFERENCE.md#weapons-station-blueprint).
- Verified: blueprint tests 12/12; `npm run build` OK; full suite 815/822 with 7 integration
  timeouts (5 s) that pass when re-run on their own; `format:check` flags `index.html` and the
  2026-12-05 note, both outside this change. Compared in the browser against plate 5, the DTMB
  schematic and the 1:250 plan; a live fire/reload cycle drove the indicators in game.
- Learned: the three plans agree on a ~0.7 m bow sheer while `DECK_TABLE` in `typeVIIC.ts`
  raises the bow 1.6 m; the blueprint follows the plans and the 3D model was left as is.
