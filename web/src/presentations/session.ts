/**
 * In-memory state for the 202 peer-review tab. Deliberately separate from the
 * exam-grading store: the two workflows share no data. Nothing persists.
 */

import type { PresLayout } from './layout';

export type PresPage = {
  pageNum: number;
  /** Rectified page as PNG; decoded on demand to keep a 30-page batch small. */
  image: Blob;
  width: number;
  height: number;
  nameCrop: ImageBitmap;
  /** [questionIdx][columnIdx] -> value index or null */
  detected: (number | null)[][];
  edited: (number | null)[][];
  flags: (string | null)[][];
  notes: string[];
  /** cells the user has clicked; their flags count as resolved */
  touched: Set<string>;
  reviewer: string | null;
};

export const cellKey = (qi: number, ci: number) => `${qi}:${ci}`;

type LogLine = { kind: 'info' | 'warn' | 'err'; text: string };

export type PresState = {
  pdfFile: File | null;
  layout: PresLayout | null;
  layoutName: string | null;
  classList: string[] | null;
  classListName: string | null;
  pages: PresPage[];
  current: number;
  busy: string | null;
  log: LogLine[];
};

const state: PresState = {
  pdfFile: null,
  layout: null,
  layoutName: null,
  classList: null,
  classListName: null,
  pages: [],
  current: 0,
  busy: null,
  log: [],
};

const listeners = new Set<() => void>();

export const pres = {
  state: state as Readonly<PresState>,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  update(patch: Partial<PresState>) {
    Object.assign(state, patch);
    listeners.forEach(fn => fn());
  },
  log(text: string, kind: LogLine['kind'] = 'info') {
    state.log = [...state.log, { kind, text }];
    listeners.forEach(fn => fn());
  },
  setCell(page: number, qi: number, ci: number, value: number | null) {
    const p = state.pages[page];
    if (!p) return;
    p.edited[qi]![ci] = value;
    p.touched.add(cellKey(qi, ci));
    listeners.forEach(fn => fn());
  },
  setReviewer(page: number, name: string | null) {
    const p = state.pages[page];
    if (!p) return;
    p.reviewer = name;
    listeners.forEach(fn => fn());
  },
};
