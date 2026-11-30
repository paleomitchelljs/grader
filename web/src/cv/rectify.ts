/**
 * Four-point perspective rectification.
 *
 * Warps the page so the 4 corner fiducials land on a rectangle with the
 * template's exact aspect ratio (180mm horizontal; vertical depends on row
 * count — see latex/bubble_sheet.tex). After rectification the bubble grid
 * is axis-aligned by construction.
 *
 * Anchor positions (used by grid.ts for per-column bubble placement) are
 * computed from template geometry rather than detected: in canonical coords
 * we know each anchor should be 5mm below TL, evenly spaced at the column
 * pitch derived from numColumns/numChoices. This removes the failure mode
 * where per-blob strict filters rejected one of the three anchor circles
 * and collapsed detection for the whole page.
 *
 * If corner detection can't find 4 good candidates, we fall back to the old
 * detectSheetMarkers path — never worse than today.
 */

import { cv } from './opencv-loader';
import type { Markers, SheetConfig } from '../types';
import { findFourCorners } from './corners';
import { detectAnchorDiscs, detectSheetMarkers } from './markers';

const TEMPLATE_WIDTH_MM = 180;            // TL to TR
const TEMPLATE_ANCHOR_Y_OFFSET_MM = 5;    // anchor y = TL_y + 5mm (60mm - 55mm)
const TEMPLATE_TL_X_MM = 15;              // TL's x on the physical page

// TL-to-BL span = anchor offset + maxRows * row pitch + tail margin to BL.
// Matches the formula used in latex/bubble_sheet_body.tex so template and
// scanner agree for any row count.
const TEMPLATE_ROW_PITCH_MM = 7.0;        // matches \RowHeight in the template
const TEMPLATE_LAST_ROW_TO_BL_MM = 7.17;  // gap from last row centre to BL

const TEMPLATE_ANCHOR_X_FIRST_MM = 30;
const TEMPLATE_ANCHOR_X_RIGHT_EDGE_MM = 183;
const TEMPLATE_X_PITCH_MM = 6.0;          // matches \XPitch in the template

function templateHeightMm(maxRows: number): number {
  return TEMPLATE_ANCHOR_Y_OFFSET_MM
    + maxRows * TEMPLATE_ROW_PITCH_MM
    + TEMPLATE_LAST_ROW_TO_BL_MM;
}

function maxRowsFromConfig(config: SheetConfig): number {
  return Math.max(...config.columns.map(([a, b]) => b - a + 1));
}

export type RectifyResult = {
  imageData: ImageData;
  markers: Markers | null;
  rectified: boolean;
};

export function rectifyPage(imageData: ImageData, config: SheetConfig): RectifyResult {
  const corners = findFourCorners(imageData);
  if (!corners) {
    const legacy = detectSheetMarkers(imageData, config);
    console.warn('[grader] rectify: could not find 4 corners, using legacy path', {
      legacyHasTL: !!legacy?.tl, legacyHasTR: !!legacy?.tr,
      legacyHasBL: !!legacy?.bl, legacyHasBR: !!legacy?.br,
      legacyAnchorCount: legacy?.anchors.length ?? 0,
    });
    return { imageData, markers: legacy, rectified: false };
  }

  const [tl, tr, br, bl] = corners;

  const hLenTop = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const hLenBottom = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
  const vLenLeft = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  const vLenRight = Math.hypot(br[0] - tr[0], br[1] - tr[1]);

  // The corner box's measured aspect encodes the sheet's row count (height =
  // 5 + rows*7 + 7.17 mm on a 180mm width). Rows are 7mm ≈ 4-5% of the
  // height, well above scanner aspect error, so rounding recovers the exact
  // count — this is what lets a 40-question sheet rectify correctly when the
  // app was expecting a 50-question one. An implausible result (wildly
  // cropped scan, wrong quad) falls back to the configured layout.
  const aspectObs = (hLenTop + hLenBottom) / (vLenLeft + vLenRight);
  const rowsFromAspect = Math.round(
    (TEMPLATE_WIDTH_MM / aspectObs - TEMPLATE_ANCHOR_Y_OFFSET_MM - TEMPLATE_LAST_ROW_TO_BL_MM)
    / TEMPLATE_ROW_PITCH_MM,
  );
  const configRows = maxRowsFromConfig(config);
  const maxRows = rowsFromAspect >= 3 && rowsFromAspect <= 40 ? rowsFromAspect : configRows;
  if (maxRows !== configRows) {
    console.info('[grader] rectify: row count inferred from corner aspect', {
      aspectObs: +aspectObs.toFixed(3), rowsFromAspect, configRows,
    });
  }
  const heightMm = templateHeightMm(maxRows);

  const canonicalW = 0.5 * (hLenTop + hLenBottom);
  const canonicalH = canonicalW * (heightMm / TEMPLATE_WIDTH_MM);

  const tlX = tl[0];
  const tlY = tl[1];

  const srcPts = cv.matFromArray(
    4, 1, cv.CV_32FC2,
    [tl[0], tl[1], tr[0], tr[1], br[0], br[1], bl[0], bl[1]],
  );
  const dstPts = cv.matFromArray(
    4, 1, cv.CV_32FC2,
    [
      tlX,              tlY,
      tlX + canonicalW, tlY,
      tlX + canonicalW, tlY + canonicalH,
      tlX,              tlY + canonicalH,
    ],
  );
  const H = cv.getPerspectiveTransform(srcPts, dstPts);
  srcPts.delete();
  dstPts.delete();

  const srcImg = cv.matFromImageData(imageData);
  const dstImg = new cv.Mat();
  const dsize = new cv.Size(imageData.width, imageData.height);
  cv.warpPerspective(
    srcImg, dstImg, H, dsize,
    cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255),
  );
  const rectifiedData = new ImageData(
    new Uint8ClampedArray(dstImg.data),
    dstImg.cols,
    dstImg.rows,
  );
  srcImg.delete();
  dstImg.delete();
  H.delete();

  const mmToPx = canonicalW / TEMPLATE_WIDTH_MM;
  const anchorY = tlY + TEMPLATE_ANCHOR_Y_OFFSET_MM * mmToPx;
  const anchorXOffsetsMm = templateAnchorXOffsetsMm(config.numColumns, config.numChoices);
  const predictedAnchors = anchorXOffsetsMm.map(
    offsetMm => [tlX + offsetMm * mmToPx, anchorY] as const,
  );
  const anchors = snapAnchorsToDetections(rectifiedData, predictedAnchors, mmToPx, tlY);

  const rectifiedMarkers: Markers = {
    tl: [tlX, tlY],
    tr: [tlX + canonicalW, tlY],
    bl: [tlX, tlY + canonicalH],
    br: [tlX + canonicalW, tlY + canonicalH],
    blY: tlY + canonicalH,
    anchors,
  };

  console.info('[grader] rectify: applied perspective warp', {
    detectedTL: tl, detectedTR: tr, detectedBR: br, detectedBL: bl,
    hLenTop: +hLenTop.toFixed(1), hLenBottom: +hLenBottom.toFixed(1),
    vLenLeft: +vLenLeft.toFixed(1),
    vLenRight: +vLenRight.toFixed(1),
    canonicalW: +canonicalW.toFixed(1),
    canonicalH: +canonicalH.toFixed(1),
    anchorsTemplateMm: anchorXOffsetsMm.map(mm => +mm.toFixed(2)),
    anchorsPx: anchors.map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)]),
  });

  return { imageData: rectifiedData, markers: rectifiedMarkers, rectified: true };
}

/**
 * Snap template-predicted anchor positions to the solid discs actually
 * printed on the sheet.
 *
 * The prediction assumes the template's nominal margins; sheets printed from
 * a tweaked template (different anchor spacing, shifted columns, different
 * choice count) put the discs somewhere else, and blindly trusting the
 * prediction misplaces the whole bubble grid. In the rectified frame the
 * anchor row's y is known within a millimetre or two, so we detect discs in
 * that band and move each predicted anchor to its nearest detection. A
 * prediction with no detection nearby stays where it was — a page with dirt
 * or a missing disc is never worse than the old behavior.
 *
 * When the number of detected discs equals the number of expected columns we
 * trust the detections outright (assigned left-to-right), with no distance
 * limit: a template with a different choice count moves the later anchors by
 * more than a snap window (up to 12mm+), and the disc count matching is
 * already strong evidence we found the real anchor row.
 */
function snapAnchorsToDetections(
  rectifiedData: ImageData,
  predicted: ReadonlyArray<readonly [number, number]>,
  mmToPx: number,
  tlY: number,
): Array<readonly [number, number]> {
  const bandTop = tlY + (TEMPLATE_ANCHOR_Y_OFFSET_MM - 3.5) * mmToPx;
  const bandBottom = tlY + (TEMPLATE_ANCHOR_Y_OFFSET_MM + 4.5) * mmToPx;
  const discs = detectAnchorDiscs(rectifiedData, bandTop, bandBottom, mmToPx);
  if (discs.length === 0) return [...predicted];

  if (discs.length === predicted.length) {
    const assigned = discs.map(d => [d.cx, d.cy] as const);
    const maxShiftMm = Math.max(
      ...assigned.map((a, i) => Math.abs(a[0] - predicted[i]![0]) / mmToPx),
    );
    if (maxShiftMm > 0.8) {
      console.info('[grader] rectify: using detected anchor discs directly', {
        count: discs.length, maxShiftMm: +maxShiftMm.toFixed(2),
      });
    }
    return assigned;
  }

  // Snap window: generous enough to absorb margin drift and choice-count
  // spacing differences (~6mm), tight enough not to jump to a neighboring
  // column (columns are ≥40mm apart on every plausible layout).
  const colSpacingPx = predicted.length > 1
    ? Math.abs(predicted[1]![0] - predicted[0]![0])
    : Number.POSITIVE_INFINITY;
  const snapWindow = Math.min(9 * mmToPx, 0.45 * colSpacingPx);

  const used = new Set<number>();
  const snapped = predicted.map(([px, py]) => {
    let bestIdx = -1;
    let bestDist = snapWindow;
    discs.forEach((d, i) => {
      if (used.has(i)) return;
      const dist = Math.abs(d.cx - px);
      if (dist < bestDist) { bestDist = dist; bestIdx = i; }
    });
    if (bestIdx === -1) return [px, py] as const;
    used.add(bestIdx);
    return [discs[bestIdx]!.cx, discs[bestIdx]!.cy] as const;
  });

  const moved = snapped.filter((s, i) => Math.abs(s[0] - predicted[i]![0]) > 0.8 * mmToPx);
  if (moved.length > 0) {
    console.info('[grader] rectify: snapped anchors to detected discs', {
      discsFound: discs.length,
      snappedCount: used.size,
      maxShiftMm: +Math.max(
        ...snapped.map((s, i) => Math.abs(s[0] - predicted[i]![0]) / mmToPx),
      ).toFixed(2),
    });
  }
  return snapped;
}

/**
 * Column anchor x-positions measured from the template's TL (mm). Mirrors
 * the derivation in latex/bubble_sheet.tex so the two can't disagree.
 */
function templateAnchorXOffsetsMm(numColumns: number, numChoices: number): number[] {
  const anchorXLast = TEMPLATE_ANCHOR_X_RIGHT_EDGE_MM - (numChoices - 1) * TEMPLATE_X_PITCH_MM;
  const colSpacing = numColumns > 1
    ? (anchorXLast - TEMPLATE_ANCHOR_X_FIRST_MM) / (numColumns - 1)
    : 0;
  return Array.from({ length: numColumns }, (_, i) =>
    TEMPLATE_ANCHOR_X_FIRST_MM + i * colSpacing - TEMPLATE_TL_X_MM,
  );
}
