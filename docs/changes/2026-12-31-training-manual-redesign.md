# Training orders and ship's manual

- What: Naval training is now a typed order on a steel board, with watch emblems, per-watch
  progress, a "done" stamp and an illustrated syllabus. The controls guide is a six-chapter
  manual with typewriter key caps and brass plates for on-screen controls.
- Why: Owner request for a more immersive 1940s look and a clearer visual hierarchy.
- Where: `schoolPanel.ts`, `school.css`, `controlsGuide.ts`, `controlsGuide.css`,
  `helpReference`, new pictograms in `components.ts`.
- Verified: Browser at desktop size, 844 × 390 and 375 × 812, standard and night panel lighting.
  Physical touch review remains.
- Learned: `helpReference` rows carry a chapter id and a source (`keys` or `screen`). Desktop no
  longer lists touch-helm glyphs, which are only shown on coarse pointers. No font was bundled.
