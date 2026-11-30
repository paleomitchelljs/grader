/**
 * Scanner for the BIO202 presentation peer-review sheet.
 *
 * The sheet has a hollow anchor square at page top-left and solid squares at
 * the other three corners. We find the four squares, use the hollow one to
 * fix orientation (so 90/180/270-degree scans work), warp the page onto a
 * canonical mm grid, and sample every bubble listed in the layout JSON.
 *
 * Pure CV + typed arrays (no DOM canvas) so it runs headless under vitest.
 */

import { cv } from '../cv/opencv-loader';
import type { PresLayout, PresPoint } from './layout';

/** Canonical raster resolution (~203 DPI). */
export const PX_PER_MM = 8;

/** Reviewer-name strip, mm from page top-left. Fixed by the LaTeX preamble flow. */
export const NAME_BOX_MM = { x0: 12, y0: 26, x1: 204, y1: 46 };

export type PresScan = {
  /** Rectified page, grayscale, PX_PER_MM resolution. */
  gray: Uint8Array;
  width: number;
  height: number;
  fiducialsFound: boolean;
  /** darkness[questionIdx][column][valueIdx], 0 (white) .. 1 (black) */
  darkness: Map<number, number[]>[];
};

export type CellReading = {
  /** index into question.values, or null if blank */
  valueIdx: number | null;
  flag: string | null;
};

type Cand = { cx: number; cy: number; side: number };

function findSquareCandidates(gray: InstanceType<typeof cv.Mat>, pxPerMm: number): Cand[] {
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const out: Cand[] = [];
  try {
    cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
    cv.findContours(binary, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      const r = cv.boundingRect(cnt);
      cnt.delete();
      const maxSide = Math.max(r.width, r.height);
      const minSide = Math.max(1, Math.min(r.width, r.height));
      if (maxSide < 3.5 * pxPerMm || maxSide > 13 * pxPerMm) continue;
      if (maxSide / minSide > 1.5) continue;
      // External contour of the hollow anchor still encloses its hole, so
      // fill stays near 1 for both marker types.
      if (area / (r.width * r.height) < 0.7) continue;
      out.push({ cx: r.x + r.width / 2, cy: r.y + r.height / 2, side: maxSide });
    }
  } finally {
    binary.delete();
    contours.delete();
    hierarchy.delete();
  }
  return out;
}

/** Page-corner role of a mm point: 0=TL, 1=TR, 2=BR, 3=BL (clockwise). */
function cornerRole(p: PresPoint, pageW: number, pageH: number): number {
  const right = p.x > pageW / 2;
  const bottom = p.y > pageH / 2;
  return !bottom ? (right ? 1 : 0) : (right ? 2 : 3);
}

function meanAt(g: Uint8Array, w: number, h: number, cx: number, cy: number, r: number): number {
  let sum = 0;
  let n = 0;
  const r2 = r * r;
  for (let y = Math.max(0, Math.round(cy - r)); y <= Math.min(h - 1, Math.round(cy + r)); y++) {
    for (let x = Math.max(0, Math.round(cx - r)); x <= Math.min(w - 1, Math.round(cx + r)); x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > r2) continue;
      sum += g[y * w + x]!;
      n++;
    }
  }
  return n > 0 ? sum / n : 255;
}

/**
 * Locate the four corner markers. Returns image points indexed by page-corner
 * role (TL, TR, BR, BL), or null.
 */
function locateCorners(gray: InstanceType<typeof cv.Mat>, layout: PresLayout): Array<[number, number]> | null {
  const w = gray.cols;
  const h = gray.rows;
  const pxPerMm = Math.max(w, h) / Math.max(...layout.pageMm);
  const cands = findSquareCandidates(gray, pxPerMm);
  if (cands.length < 4) return null;

  const imgCorners: Array<[number, number]> = [[0, 0], [w, 0], [w, h], [0, h]];
  const maxDist = 0.3 * Math.hypot(w, h);
  const winners: Cand[] = [];
  for (const [rx, ry] of imgCorners) {
    let best: Cand | null = null;
    let bestD = Infinity;
    for (const c of cands) {
      const d = Math.hypot(c.cx - rx, c.cy - ry);
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!best || bestD > maxDist || winners.includes(best)) return null;
    winners.push(best);
  }

  // The anchor is the hollow one. Its 3 mm white centre survives any sane
  // scan; size (9 mm vs 6 mm) is the tiebreak if the hole got filled in.
  const data = gray.data as Uint8Array;
  const hollowness = winners.map(c => meanAt(data, w, h, c.cx, c.cy, 0.8 * pxPerMm) / 255);
  let anchorImgIdx = hollowness.indexOf(Math.max(...hollowness));
  if (hollowness.filter(v => v > 0.5).length !== 1) {
    const sides = winners.map(c => c.side);
    anchorImgIdx = sides.indexOf(Math.max(...sides));
  }

  const [pw, ph] = layout.pageMm;
  const anchorRole = cornerRole(layout.anchor, pw, ph);
  const byRole: Array<[number, number]> = new Array(4);
  for (let role = 0; role < 4; role++) {
    const imgIdx = (anchorImgIdx + role - anchorRole + 8) % 4;
    byRole[role] = [winners[imgIdx]!.cx, winners[imgIdx]!.cy];
  }
  return byRole;
}

export function scanPresentationPage(image: ImageData, layout: PresLayout): PresScan {
  const [pw, ph] = layout.pageMm;
  const outW = Math.round(pw * PX_PER_MM);
  const outH = Math.round(ph * PX_PER_MM);

  const src = cv.matFromImageData(image);
  const gray = new cv.Mat();
  const warped = new cv.Mat();
  let fiducialsFound = false;
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const imgPts = locateCorners(gray, layout);

    let srcPts: number[];
    let dstPts: number[];
    if (imgPts) {
      fiducialsFound = true;
      const pagePts = new Array<PresPoint>(4);
      for (const p of [layout.anchor, ...layout.fiducials]) pagePts[cornerRole(p, pw, ph)] = p;
      srcPts = imgPts.flat();
      dstPts = pagePts.flatMap(p => [p.x * PX_PER_MM, p.y * PX_PER_MM]);
    } else {
      // Assume an upright full-page scan.
      const w = gray.cols;
      const h = gray.rows;
      srcPts = [0, 0, w, 0, w, h, 0, h];
      dstPts = [0, 0, outW, 0, outW, outH, 0, outH];
    }
    const s = cv.matFromArray(4, 1, cv.CV_32FC2, srcPts);
    const d = cv.matFromArray(4, 1, cv.CV_32FC2, dstPts);
    const M = cv.getPerspectiveTransform(s, d);
    cv.warpPerspective(gray, warped, M, new cv.Size(outW, outH), cv.INTER_AREA,
      cv.BORDER_CONSTANT, new cv.Scalar(255));
    s.delete(); d.delete(); M.delete();

    const g = new Uint8Array(warped.data as Uint8Array);
    const r = 0.36 * layout.bubbleDiameter * PX_PER_MM;
    const darkness = layout.questions.map(q => {
      const perCol = new Map<number, number[]>();
      for (const { col } of layout.columns) {
        const pts = q.bubbles.get(col) ?? [];
        perCol.set(col, pts.map(b => 1 - meanAt(g, outW, outH, b.x * PX_PER_MM, b.y * PX_PER_MM, r) / 255));
      }
      return perCol;
    });
    return { gray: g, width: outW, height: outH, fiducialsFound, darkness };
  } finally {
    src.delete();
    gray.delete();
    warped.delete();
  }
}

/**
 * Page fill threshold, measured up from the blank-bubble baseline. Each cell
 * holds at most one real mark, so >80% of bubbles are blank and the 20th
 * percentile is a clean baseline (printed ring + digit). On real scans blanks
 * sit at 0.04-0.13 and light pencil marks start near 0.28, so the cutoff is
 * a fraction of the baseline-to-peak range, with a floor that clears the
 * darkest blank glyph ("10").
 */
const MIN_SEPARATION = 0.12;
const MAX_SEPARATION = 0.25;
const RELATIVE_POSITION = 0.25;

export function pageThreshold(scan: PresScan): number {
  const all: number[] = [];
  for (const perCol of scan.darkness) for (const vals of perCol.values()) all.push(...vals);
  if (all.length === 0) return 0.3;
  all.sort((a, b) => a - b);
  const at = (p: number) => all[Math.min(all.length - 1, Math.floor(p * all.length))]!;
  const baseline = at(0.2);
  const peak = at(0.99);
  const sep = Math.min(MAX_SEPARATION, Math.max(MIN_SEPARATION, RELATIVE_POSITION * (peak - baseline)));
  return baseline + sep;
}

/**
 * One mark per cell. Several marks above threshold (typically a crossed-out
 * first choice) resolve to the darkest one but are flagged for review.
 */
export function readCell(values: number[], threshold: number): CellReading {
  if (values.length === 0) return { valueIdx: null, flag: null };
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]);
  const [top, topIdx] = order[0]!;
  const above = order.filter(([v]) => v >= threshold);
  if (above.length === 0) {
    return {
      valueIdx: null,
      flag: top >= threshold * 0.7 ? 'faint mark' : 'blank',
    };
  }
  if (above.length > 1) return { valueIdx: topIdx, flag: `${above.length} marks` };
  return { valueIdx: topIdx, flag: null };
}

export type PageReading = {
  threshold: number;
  /** cells[questionIdx][columnIdx], columnIdx indexing layout.columns */
  cells: CellReading[][];
  notes: string[];
};

/**
 * Read every cell on a page. A presenter column with no marks at all is
 * almost always deliberate (reviewers skip their own talk), so it gets one
 * page note instead of a blank flag on every row.
 */
export function readPage(scan: PresScan, layout: PresLayout): PageReading {
  const threshold = pageThreshold(scan);
  const cells = layout.questions.map((_, qi) =>
    layout.columns.map(({ col }) => readCell(scan.darkness[qi]!.get(col) ?? [], threshold)));
  const notes: string[] = [];
  if (!scan.fiducialsFound) notes.push('Corner markers not found; assumed an upright full-page scan.');
  layout.columns.forEach(({ presenter }, ci) => {
    if (cells.every(row => row[ci]!.flag === 'blank')) {
      cells.forEach(row => { row[ci]!.flag = null; });
      notes.push(`No marks for ${presenter}.`);
    }
  });
  return { threshold, cells, notes };
}
