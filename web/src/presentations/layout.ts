/**
 * Peer-review presentation sheets (BIO202): layout JSON + class list parsing.
 *
 * The JSON is the one written by 202/<year>/make_sheets.py next to each
 * sheet's .tex. It is the single source of truth for bubble geometry and
 * presenter names, so changing the generator (rows, values, column count)
 * needs no change here.
 */

export type PresValue = number | string;

export type PresBubble = { value: PresValue; x: number; y: number };

export type PresQuestion = {
  id: string;
  values: PresValue[];
  /** column index -> bubble centres (mm from page top-left), in value order */
  bubbles: Map<number, PresBubble[]>;
};

export type PresColumn = { col: number; presenter: string };

export type PresPoint = { x: number; y: number };

export type PresLayout = {
  date: string;
  sheetCode: string;
  pageMm: [number, number];
  bubbleDiameter: number;
  anchor: PresPoint;
  fiducials: PresPoint[];
  columns: PresColumn[];
  questions: PresQuestion[];
};

export function parsePresLayout(text: string): PresLayout {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j: any = JSON.parse(text);
  if (!j || !Array.isArray(j.questions) || !Array.isArray(j.columns) || !j.anchor || !Array.isArray(j.fiducials)) {
    throw new Error('Not a presentation-sheet layout JSON (needs anchor, fiducials, columns, questions).');
  }
  if (j.fiducials.length !== 3) {
    throw new Error(`Expected 3 secondary fiducials, found ${j.fiducials.length}.`);
  }
  const columns: PresColumn[] = j.columns
    .filter((c: { presenter: string | null }) => c.presenter)
    .map((c: { col: number; presenter: string }) => ({ col: c.col, presenter: c.presenter }));
  const questions: PresQuestion[] = j.questions.map((q: {
    id: string; values: PresValue[]; bubbles: Record<string, PresBubble[]>;
  }) => {
    const bubbles = new Map<number, PresBubble[]>();
    for (const [k, pts] of Object.entries(q.bubbles)) {
      bubbles.set(Number(k), pts.map(p => ({ value: p.value, x: p.x, y: p.y })));
    }
    return { id: q.id, values: q.values, bubbles };
  });
  return {
    date: String(j.date ?? ''),
    sheetCode: String(j.sheet_code ?? ''),
    pageMm: j.page_mm ?? [215.9, 279.4],
    bubbleDiameter: Number(j.bubble_diameter ?? 4.6),
    anchor: { x: j.anchor.x, y: j.anchor.y },
    fiducials: j.fiducials.map((f: PresPoint) => ({ x: f.x, y: f.y })),
    columns,
    questions,
  };
}

/** class_list.txt: one student per line, name in the first tab-separated field. */
export function parseClassList(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const name = (line.split('\t')[0] ?? '').trim();
    if (name) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Numeric value written to CSV. Y/N items are binary (Y=1, N=0) per the
 * gradebook convention; numeric scales pass through.
 */
export function numericValue(v: PresValue): number {
  if (typeof v === 'number') return v;
  const s = v.trim().toLowerCase();
  if (s === 'y' || s === 'yes') return 1;
  if (s === 'n' || s === 'no') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
