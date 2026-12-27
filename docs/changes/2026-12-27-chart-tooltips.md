# Navigation chart tooltips no longer clipped

- What: chart tooltips open below their button in a floating paper note, flip when needed and stay
  inside the window; touch long press explains a button without pressing it.
- Why: they opened upwards and `.chart-panel .panel-body { overflow: hidden }` cut them off.
- Where: `src/ui/tooltipLayer.ts`, `ChartStation`, tooltip section of `src/ui/naval.css`.
- Verified: `npm run check`, `npm run build`; headless Chromium on the preview build at
  1920x1080 to 800x600, emulated 67-200 % zoom, phone landscape, keyboard and emulated touch.
  Left for manual review: a real touch device, Firefox and Safari.
- Learned: the Popover API top layer also escapes the panel's `filter` during electrical faults.
