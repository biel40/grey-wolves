/** Measured against the local Legionnaire remaster, including its quiet lead-in. */
const beatS = 60 / 85;
export const MENU_SCORE = Object.freeze({
  firstBeatS: 1.4,
  beatS,
  /** Swap subjects just before the iris opens, while the shutter is opaque. */
  cutLeadS: 0.08,
  pullbackS: 4 * beatS,
});

/** First accent at or after the earliest safe opening, measured from the start of the MP3. */
export function nextMenuBeatS(earliestS: number): number {
  const { firstBeatS } = MENU_SCORE;
  const beat = Math.max(0, Math.ceil((earliestS - firstBeatS) / beatS));
  return firstBeatS + beat * beatS;
}
