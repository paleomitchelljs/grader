/**
 * Sheet-layout inference from the rectified page.
 *
 * The LaTeX template is fully parameterized (questions, columns, choices) but
 * historically the scanner only knew the two named layouts. This module reads
 * the remaining free parameters off the page itself:
 *
 *   - row count comes from the fiducial geometry (blY vs anchor row);
 *   - choice count comes from where the printed bubble outlines stop along
 *     each row (a printed but unfilled bubble ring is measurably darker than
 *     blank paper over a bubble-sized box);
 *   - the exact question count comes from checking which columns have a
 *     printed bubble row at the very bottom (the template gives leftover
 *     questions to the earliest columns, so late columns may be one short).
 *
 * Inference only runs on a rectified page with markers. Anything ambiguous
 * returns the incoming config unchanged, so the two named layouts behave
 * exactly as before.
 */

import type { Markers, SheetConfig } from '../types';
import { configForLayout, defaultColumns, layoutKey } from '../types';
import { meanRegion, toGrayscale } from './bubbles';

const TEMPLATE_WIDTH_MM = 180;
const X_PITCH_RATIO = 6.0 / 180.0;
const ROW_HEIGHT_RATIO = 7.0 / 180.0;
const LAST_ROW_TO_BL_MM = 7.17;

/** A printed ring must beat blank paper by this much mean darkness over a bubble box. */
const RING_PRESENCE_CONTRAST = 0.025;
/** Rows sampled per column when probing choice-count presence. */
const PRESENCE_SAMPLE_ROWS = 5;
const MAX_CHOICES = 10;

export type LayoutInference = {
  config: SheetConfig;
  changed: boolean;
  note: string | null;
};

export function inferLayoutFromSheet(
  imageData: ImageData,
  markers: Markers,
  config: SheetConfig,
): LayoutInference {
  const unchanged: LayoutInference = { config, changed: false, note: null };

  const hSpan = markers.tr[0] - markers.tl[0];
  if (hSpan <= 0) return unchanged;
  const pitch = X_PITCH_RATIO * hSpan;
  const rowH = ROW_HEIGHT_RATIO * hSpan;
  const mmToPx = hSpan / TEMPLATE_WIDTH_MM;
  const anchorY = markers.anchors.reduce((s, a) => s + a[1], 0) / markers.anchors.length;
  const numColumns = markers.anchors.length;

  const maxRows = Math.round((markers.blY - anchorY - LAST_ROW_TO_BL_MM * mmToPx) / rowH);
  if (maxRows < 1 || maxRows > 45) return unchanged;

  const { width, height } = imageData;
  const gray = toGrayscale(imageData);
  const boxR = Math.max(2, Math.round(pitch / 3));
  const darknessAt = (x: number, y: number) =>
    1 - meanRegion(gray, width, height, Math.round(x), Math.round(y), boxR) / 255;

  // Paper reference: diagonal midpoints between bubble positions are blank
  // on every layout. Median over all columns and a few rows.
  const paperSamples: number[] = [];
  const probeRows = Math.min(PRESENCE_SAMPLE_ROWS, maxRows);
  for (const [ax] of markers.anchors) {
    for (let r = 0; r < probeRows; r++) {
      const y = anchorY + (r + 1) * rowH - 0.5 * rowH;
      paperSamples.push(darknessAt(ax + 0.5 * pitch, y));
    }
  }
  const paperDark = median(paperSamples);

  const ringPresent = (x: number, y: number) =>
    darknessAt(x, y) > paperDark + RING_PRESENCE_CONTRAST;

  // Choice count: walk right from each anchor until the printed rings stop.
  // Majority across columns; per column the median over sampled rows makes a
  // single filled/erased/dirty row harmless.
  const columnHasChoice = (ax: number, c: number): boolean => {
    const x = ax + c * pitch;
    if (x + boxR >= width) return false;
    const vals: number[] = [];
    for (let r = 0; r < probeRows; r++) {
      vals.push(darknessAt(x, anchorY + (r + 1) * rowH));
    }
    return median(vals) > paperDark + RING_PRESENCE_CONTRAST;
  };

  let numChoices = 0;
  for (let c = 0; c < MAX_CHOICES; c++) {
    const presentCols = markers.anchors.filter(([ax]) => columnHasChoice(ax, c)).length;
    if (presentCols * 2 >= numColumns) numChoices = c + 1;
    else break;
  }
  if (numChoices < 2) {
    // Couldn't even see the "a"/"b" rings — presence probing isn't working
    // on this page (odd contrast, heavy marks). Don't guess.
    return { config, changed: false, note: 'layout probe inconclusive; using configured layout' };
  }

  // Ragged tail: does each column have a printed bubble row at row maxRows-1?
  const lastRowY = anchorY + maxRows * rowH;
  const shortColumns = markers.anchors.map(([ax]) => {
    let present = 0;
    for (let c = 0; c < numChoices; c++) {
      if (ringPresent(ax + c * pitch, lastRowY)) present++;
    }
    return present * 2 < numChoices; // short = most rings missing
  });
  const numShort = shortColumns.filter(Boolean).length;
  const numQuestions = numColumns * maxRows - numShort;

  // The template always shorts the *latest* columns. A detected pattern that
  // violates that (e.g. a hole in the middle) means the probe misread a
  // column; the count is still the best estimate, and defaultColumns
  // reproduces the template's actual distribution either way.
  const expectedPattern = shortColumns.every((short, i) =>
    short === (i >= numColumns - numShort),
  );
  const columns = defaultColumns(numQuestions, numColumns);

  const inferred = configForLayout(numQuestions, numColumns, numChoices, columns, config);
  if (layoutKey(inferred) === layoutKey(config)) return unchanged;

  return {
    config: inferred,
    changed: true,
    note: expectedPattern
      ? null
      : 'short-column pattern was irregular; question count is a best estimate',
  };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}
