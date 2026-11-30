/**
 * Synthetic bubble-sheet renderer for regression tests.
 *
 * Draws a full A4 page the way latex/bubble_sheet_body.tex lays it out —
 * corner fiducials, anchor discs, bubble outlines, header ink, question
 * numbers — plus configurable student marks, then returns it as ImageData.
 *
 * The geometry here is implemented from the .tex source on purpose, NOT
 * imported from the scanner's constants: if the scanner's idea of the
 * template drifts from the template itself, these tests should fail.
 */

const PAGE_W_MM = 210;
const PAGE_H_MM = 297;

// From bubble_sheet_body.tex
const CORNER_X_LEFT = 15;
const CORNER_X_RIGHT = 195;
const CORNER_Y_TOP = 55;
const CORNER_HALF = 1.75;          // 3.5mm squares
const ANCHOR_Y = 60;
const ANCHOR_R = 1.85;
const X_PITCH = 6.0;
const ROW_HEIGHT = 7.0;
const ROW_ONE_Y = ANCHOR_Y + ROW_HEIGHT;
const ANCHOR_X_FIRST = 30;
const ANCHOR_X_RIGHT_EDGE = 183;
const BUBBLE_R = 2.0;
const BUBBLE_LINE_MM = 0.14;       // 0.4pt
const LAST_ROW_TO_BL = 7.17;

export type SheetSpec = {
  numQuestions: number;
  numColumns: number;
  numChoices: number;
  /** question number -> filled choice indices (0-based) */
  answers?: Map<number, ReadonlyArray<number>>;
  /** darkness of student marks, 0..1 (pen ~0.85, pencil ~0.45, faint ~0.25) */
  fillDarkness?: number;
  /** per-question darkness override (mixed pen/pencil pages) */
  fillDarknessByQ?: Map<number, number>;
  /** radius of student marks in mm (sloppy small marks ~1.2, full fills ~1.8) */
  fillRadiusMm?: number;
  dpi?: number;
  /** uniform scale of all page content about the page centre (printer fit-to-page) */
  contentScale?: number;
  /** shift of all page content in mm (printer margin drift) */
  offsetXMm?: number;
  offsetYMm?: number;
  /** override template anchor geometry — for margin-robustness tests */
  anchorXFirstMm?: number;
  anchorXRightEdgeMm?: number;
  rotate180?: boolean;
  /** uniform pixel noise amplitude in gray levels, deterministic via seed */
  noise?: number;
  seed?: number;
};

export type SheetGeometry = {
  pxPerMm: number;
  maxRows: number;
  bottomCornerY: number;
  anchorXs: number[];           // page mm, pre-transform
  colRanges: Array<[number, number]>;
};

export function sheetGeometry(spec: SheetSpec): SheetGeometry {
  const { numQuestions, numColumns, numChoices } = spec;
  const dpi = spec.dpi ?? 200;
  const baseRows = Math.floor(numQuestions / numColumns);
  const extra = numQuestions % numColumns;
  const maxRows = baseRows + (extra > 0 ? 1 : 0);
  const anchorXFirst = spec.anchorXFirstMm ?? ANCHOR_X_FIRST;
  const anchorXLast =
    (spec.anchorXRightEdgeMm ?? ANCHOR_X_RIGHT_EDGE) - (numChoices - 1) * X_PITCH;
  const colSpacing = numColumns > 1 ? (anchorXLast - anchorXFirst) / (numColumns - 1) : 0;
  const anchorXs = Array.from({ length: numColumns }, (_, i) => anchorXFirst + i * colSpacing);

  const colRanges: Array<[number, number]> = [];
  let qStart = 1;
  for (let i = 0; i < numColumns; i++) {
    const rows = baseRows + (i < extra ? 1 : 0);
    colRanges.push([qStart, qStart + rows - 1]);
    qStart += rows;
  }

  return {
    pxPerMm: dpi / 25.4,
    maxRows,
    bottomCornerY: ANCHOR_Y + maxRows * ROW_HEIGHT + LAST_ROW_TO_BL,
    anchorXs,
    colRanges,
  };
}

/** mulberry32 — deterministic noise so failures reproduce */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class PageCanvas {
  readonly w: number;
  readonly h: number;
  readonly dark: Float32Array;
  private readonly pxPerMm: number;
  private readonly scale: number;
  private readonly dxMm: number;
  private readonly dyMm: number;

  constructor(pxPerMm: number, scale: number, dxMm: number, dyMm: number) {
    this.pxPerMm = pxPerMm;
    this.scale = scale;
    this.dxMm = dxMm;
    this.dyMm = dyMm;
    this.w = Math.round(PAGE_W_MM * pxPerMm);
    this.h = Math.round(PAGE_H_MM * pxPerMm);
    this.dark = new Float32Array(this.w * this.h);
  }

  /** page mm -> device px, applying content scale about page centre + offset */
  tx(xMm: number): number {
    return (PAGE_W_MM / 2 + (xMm - PAGE_W_MM / 2) * this.scale + this.dxMm) * this.pxPerMm;
  }
  ty(yMm: number): number {
    return (PAGE_H_MM / 2 + (yMm - PAGE_H_MM / 2) * this.scale + this.dyMm) * this.pxPerMm;
  }
  len(mm: number): number {
    return mm * this.scale * this.pxPerMm;
  }

  private compose(x: number, y: number, v: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || v <= 0) return;
    const i = y * this.w + x;
    if (v > this.dark[i]!) this.dark[i] = v;
  }

  fillCircle(cxMm: number, cyMm: number, rMm: number, d: number) {
    const cx = this.tx(cxMm), cy = this.ty(cyMm), r = this.len(rMm);
    const x1 = Math.floor(cx - r - 1), x2 = Math.ceil(cx + r + 1);
    const y1 = Math.floor(cy - r - 1), y2 = Math.ceil(cy + r + 1);
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const cov = Math.min(1, Math.max(0, r - dist + 0.5));
        this.compose(x, y, d * cov);
      }
    }
  }

  strokeCircle(cxMm: number, cyMm: number, rMm: number, widthMm: number, d: number) {
    const cx = this.tx(cxMm), cy = this.ty(cyMm), r = this.len(rMm);
    const hw = this.len(widthMm) / 2;
    const rOut = r + hw + 1;
    const x1 = Math.floor(cx - rOut), x2 = Math.ceil(cx + rOut);
    const y1 = Math.floor(cy - rOut), y2 = Math.ceil(cy + rOut);
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const cov = Math.min(1, Math.max(0, hw - Math.abs(dist - r) + 0.5));
        this.compose(x, y, d * cov);
      }
    }
  }

  fillRect(x1Mm: number, y1Mm: number, x2Mm: number, y2Mm: number, d: number) {
    const px1 = this.tx(x1Mm), px2 = this.tx(x2Mm);
    const py1 = this.ty(y1Mm), py2 = this.ty(y2Mm);
    const xa = Math.floor(px1), xb = Math.ceil(px2);
    const ya = Math.floor(py1), yb = Math.ceil(py2);
    for (let y = ya; y < yb; y++) {
      const covY = Math.min(y + 1, py2) - Math.max(y, py1);
      if (covY <= 0) continue;
      for (let x = xa; x < xb; x++) {
        const covX = Math.min(x + 1, px2) - Math.max(x, px1);
        if (covX <= 0) continue;
        this.compose(x, y, d * Math.min(1, covX) * Math.min(1, covY));
      }
    }
  }
}

/**
 * Simulate a couple of pen strokes standing in for a printed glyph (question
 * number, choice letter). Real glyphs are thin strokes with low bounding-box
 * fill, which the scanner's fiducial filters must reject — a solid rectangle
 * here would create fake fiducials that don't exist on real sheets.
 */
function glyphStrokes(c: PageCanvas, xRightMm: number, yCenterMm: number, count: number) {
  for (let i = 0; i < count; i++) {
    const x = xRightMm - 0.9 * (i + 1);
    c.fillRect(x - 0.15, yCenterMm - 1.0, x + 0.15, yCenterMm + 1.0, 0.85);
  }
}

export function renderSheet(spec: SheetSpec): ImageData {
  const dpi = spec.dpi ?? 200;
  const geo = sheetGeometry(spec);
  const c = new PageCanvas(
    dpi / 25.4,
    spec.contentScale ?? 1,
    spec.offsetXMm ?? 0,
    spec.offsetYMm ?? 0,
  );
  const fillDark = spec.fillDarkness ?? 0.85;
  const fillR = spec.fillRadiusMm ?? 1.7;

  // Header ink: title strokes, instruction strokes, name/date lines. Enough
  // ink above the top corners for the orientation density check to pass.
  for (const y of [17, 19.5]) c.fillRect(15, y, 90, y + 1.2, 0.8);
  for (const y of [26, 28]) c.fillRect(15, y, 150, y + 0.6, 0.5);
  c.fillRect(28, 43.8, 130, 44.2, 0.8);   // name line
  c.fillRect(152, 43.8, 195, 44.2, 0.8);  // date line
  glyphStrokes(c, 25, 44 - 1.5, 3);       // "Name" label
  c.fillRect(15, 48.8, 195, 49.2, 0.3);   // divider rule
  // A scribbled student name on the line
  for (let i = 0; i < 10; i++) {
    c.fillRect(32 + i * 3.4, 40.4, 32.6 + i * 3.4, 43.6, 0.7);
  }

  // Corner fiducials
  for (const cx of [CORNER_X_LEFT, CORNER_X_RIGHT]) {
    for (const cy of [CORNER_Y_TOP, geo.bottomCornerY]) {
      c.fillRect(cx - CORNER_HALF, cy - CORNER_HALF, cx + CORNER_HALF, cy + CORNER_HALF, 1.0);
    }
  }

  // Columns
  const answers = spec.answers ?? new Map<number, ReadonlyArray<number>>();
  for (let col = 0; col < spec.numColumns; col++) {
    const ax = geo.anchorXs[col]!;
    const [qStart, qEnd] = geo.colRanges[col]!;

    c.fillCircle(ax, ANCHOR_Y, ANCHOR_R, 1.0);

    // Choice letters between anchor and row 1
    for (let ci = 0; ci < spec.numChoices; ci++) {
      glyphStrokes(c, ax + ci * X_PITCH + 0.5, ROW_ONE_Y - 3.3, 1);
    }

    for (let q = qStart; q <= qEnd; q++) {
      const y = ROW_ONE_Y + (q - qStart) * ROW_HEIGHT;
      glyphStrokes(c, ax - 4, y, q >= 10 ? 2 : 1);
      for (let ci = 0; ci < spec.numChoices; ci++) {
        const bx = ax + ci * X_PITCH;
        c.strokeCircle(bx, y, BUBBLE_R, BUBBLE_LINE_MM, 0.85);
        if (answers.get(q)?.includes(ci)) {
          c.fillCircle(bx, y, fillR, spec.fillDarknessByQ?.get(q) ?? fillDark);
        }
      }
    }
  }

  // Convert darkness -> RGBA gray
  const n = c.w * c.h;
  const out = new Uint8ClampedArray(n * 4);
  const rand = spec.noise ? prng(spec.seed ?? 42) : null;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let gray = 255 * (1 - c.dark[i]!);
    if (rand && spec.noise) gray += (rand() - 0.5) * 2 * spec.noise;
    const g = gray < 0 ? 0 : gray > 255 ? 255 : gray | 0;
    out[j] = g; out[j + 1] = g; out[j + 2] = g; out[j + 3] = 255;
  }
  let img = new ImageData(out, c.w, c.h);
  if (spec.rotate180) img = rotateImage180(img);
  return img;
}

function rotateImage180(img: ImageData): ImageData {
  const { width: w, height: h, data: src } = img;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0, n = w * h; i < n; i++) {
    const j = (n - 1 - i) * 4;
    out[j] = src[i * 4]!;
    out[j + 1] = src[i * 4 + 1]!;
    out[j + 2] = src[i * 4 + 2]!;
    out[j + 3] = src[i * 4 + 3]!;
  }
  return new ImageData(out, w, h);
}

/** One deterministic single-choice answer per question. */
export function everyQuestionAnswered(
  numQuestions: number,
  numChoices: number,
): Map<number, ReadonlyArray<number>> {
  const m = new Map<number, ReadonlyArray<number>>();
  for (let q = 1; q <= numQuestions; q++) {
    m.set(q, [(q * 7 + 3) % numChoices]);
  }
  return m;
}
