/**
 * Quadrant-based 4-corner fiducial detection.
 *
 * Each image quadrant contributes its best dark-square candidate, scored by
 * fill + squareness + proximity to the image corner. Resistant to rotation,
 * DPI variation, and partial occlusion because it doesn't depend on any
 * single per-blob filter passing *all four* true corners — each quadrant
 * just picks its best.
 *
 * Shared by rectify.ts (to warp the page) and orient.ts (to identify the
 * top/bottom strips for orientation detection).
 *
 * Corners are returned in IMAGE order: [TL, TR, BR, BL] based on image
 * position, not page-layout semantics. On an upside-down scan these are
 * still the four physical squares — but image-TL is page-BR. Use
 * orient.ts's result first if you need a correctly-oriented image.
 */

import { cv } from './opencv-loader';

// Loose plausibility range for the corner-box aspect (width/height). The
// template's reading area is 180mm wide and 5 + rows*7 + 7.17 mm tall, so
// any question count from ~4 rows (aspect ~4.5) to ~40 rows (aspect ~0.61)
// lands inside this window. The actual row count is inferred downstream from
// the measured aspect — this check only rejects quads that can't be a sheet.
const MIN_PLAUSIBLE_ASPECT = 0.55;
const MAX_PLAUSIBLE_ASPECT = 5.0;

export type CornerCandidate = {
  cx: number;
  cy: number;
  fill: number;
  circularity: number;
  maxSide: number;
};

export type CornerQuad = readonly [
  readonly [number, number],
  readonly [number, number],
  readonly [number, number],
  readonly [number, number],
];

// Corner squares are 3.5mm on a 210mm page (1.67% of W). Filters scale with
// image width so detection works at any scan DPI without retuning. The window
// is intentionally wider than the marker-candidate window in markers.ts so
// the four corners can also be considered from this pass when needed.
const A4_WIDTH_MM = 210;
const CORNER_NOMINAL_MM = 3.5;
const CORNER_SIDE_MIN_FRAC = 0.4 * CORNER_NOMINAL_MM / A4_WIDTH_MM;  // ~0.7% of W
const CORNER_SIDE_MAX_FRAC = 2.4 * CORNER_NOMINAL_MM / A4_WIDTH_MM;  // ~4.0% of W
const CORNER_AREA_MIN_FACTOR = 0.2;
const CORNER_AREA_MAX_FACTOR = 4.0;

export function findCornerCandidates(imageData: ImageData): CornerCandidate[] {
  const w = imageData.width;
  const minSidePx = CORNER_SIDE_MIN_FRAC * w;
  const maxSidePx = CORNER_SIDE_MAX_FRAC * w;
  const nominalSide = (CORNER_NOMINAL_MM / A4_WIDTH_MM) * w;
  const nominalArea = nominalSide * nominalSide;
  const minArea = CORNER_AREA_MIN_FACTOR * nominalArea;
  const maxArea = CORNER_AREA_MAX_FACTOR * nominalArea;

  const src = cv.matFromImageData(imageData);
  const gray = new cv.Mat();
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const out: CornerCandidate[] = [];
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
    cv.findContours(binary, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      const rect = cv.boundingRect(cnt);
      const maxSide = Math.max(rect.width, rect.height);
      const minSide = Math.max(1, Math.min(rect.width, rect.height));
      const aspect = maxSide / minSide;
      const boxArea = rect.width * rect.height;
      const fill = boxArea > 0 ? area / boxArea : 0;
      const perim = cv.arcLength(cnt, true);
      const circularity = perim > 0 ? (4 * Math.PI * area) / (perim * perim) : 0;
      cnt.delete();

      if (area < minArea || area > maxArea) continue;
      if (maxSide > maxSidePx || minSide < minSidePx) continue;
      if (aspect > 2.2) continue;
      if (fill < 0.5) continue;

      out.push({
        cx: rect.x + rect.width / 2,
        cy: rect.y + rect.height / 2,
        fill, circularity, maxSide,
      });
    }
  } finally {
    src.delete();
    gray.delete();
    binary.delete();
    contours.delete();
    hierarchy.delete();
  }
  return out;
}

export function findFourCorners(imageData: ImageData): CornerQuad | null {
  const w = imageData.width;
  const h = imageData.height;
  const candidates = findCornerCandidates(imageData);
  if (candidates.length < 4) return null;

  // Bucket by quadrant around the candidates' own extent midpoint, not the
  // image centre: on a short sheet (few question rows) all four fiducials sit
  // in the top half of the page, and image-centre bucketing would leave the
  // bottom quadrants empty. Order matches [TL, TR, BR, BL] clockwise.
  const cxs = candidates.map(c => c.cx);
  const cys = candidates.map(c => c.cy);
  const cx = (Math.min(...cxs) + Math.max(...cxs)) / 2;
  const cy = (Math.min(...cys) + Math.max(...cys)) / 2;
  const buckets: CornerCandidate[][] = [[], [], [], []];
  for (const c of candidates) {
    const bottom = c.cy > cy;
    const right = c.cx > cx;
    let idx: number;
    if (!bottom && !right) idx = 0;
    else if (!bottom && right) idx = 1;
    else if (bottom && right) idx = 2;
    else idx = 3;
    buckets[idx]!.push(c);
  }

  const refs: Array<readonly [number, number]> = [[0, 0], [w, 0], [w, h], [0, h]];
  const winners: Array<readonly [number, number] | null> = buckets.map((bucket, i) => {
    if (bucket.length === 0) return null;
    const [refX, refY] = refs[i]!;
    let best = bucket[0]!;
    let bestScore = scoreCornerCandidate(best, refX, refY);
    for (let k = 1; k < bucket.length; k++) {
      const s = scoreCornerCandidate(bucket[k]!, refX, refY);
      if (s > bestScore) { bestScore = s; best = bucket[k]!; }
    }
    return [best.cx, best.cy] as const;
  });

  if (winners.some(w => w === null)) return null;

  const tl = winners[0]!;
  const tr = winners[1]!;
  const br = winners[2]!;
  const bl = winners[3]!;
  if (!isPlausibleRectangle(tl, tr, br, bl)) return null;
  return [tl, tr, br, bl];
}

function scoreCornerCandidate(c: CornerCandidate, refX: number, refY: number): number {
  const dist = Math.hypot(c.cx - refX, c.cy - refY);
  // Solid square's circularity is ~π/4 ≈ 0.785 — penalise deviation.
  const squareness = -Math.abs(c.circularity - Math.PI / 4);
  return 1500 * c.fill + 800 * squareness - dist;
}

function isPlausibleRectangle(
  tl: readonly [number, number],
  tr: readonly [number, number],
  br: readonly [number, number],
  bl: readonly [number, number],
): boolean {
  const hTop = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const hBot = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
  const vLeft = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  const vRight = Math.hypot(br[0] - tr[0], br[1] - tr[1]);

  if (Math.abs(hTop - hBot) / Math.max(hTop, hBot) > 0.25) return false;
  if (Math.abs(vLeft - vRight) / Math.max(vLeft, vRight) > 0.25) return false;

  const aspect = (hTop + hBot) / (vLeft + vRight);
  return aspect >= MIN_PLAUSIBLE_ASPECT && aspect <= MAX_PLAUSIBLE_ASPECT;
}
