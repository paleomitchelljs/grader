import { numericValue, type PresLayout } from './layout';

export type ReviewPage = {
  pageNum: number;
  reviewer: string | null;
  edited: (number | null)[][];
};

function q(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function cellValue(layout: PresLayout, qi: number, idx: number | null): number | null {
  return idx == null ? null : numericValue(layout.questions[qi]!.values[idx]!);
}

/**
 * Long format, one row per (reviewer sheet, presenter). Presenters the
 * reviewer left entirely blank are omitted rather than written as empty rows.
 */
export function reviewsCsv(layout: PresLayout, pages: ReviewPage[]): string {
  const header = ['date', 'page', 'reviewer', 'presenter', ...layout.questions.map(x => x.id)];
  const lines = [header.join(',')];
  for (const p of pages) {
    layout.columns.forEach(({ presenter }, ci) => {
      const vals = layout.questions.map((_, qi) => cellValue(layout, qi, p.edited[qi]![ci]!));
      if (vals.every(v => v == null)) return;
      lines.push([layout.date, String(p.pageNum), q(p.reviewer ?? ''), q(presenter),
        ...vals.map(v => (v == null ? '' : String(v)))].join(','));
    });
  }
  return lines.join('\n') + '\n';
}

export type PresenterSummary = {
  presenter: string;
  n: number;
  /** per question: mean over reviewers who marked it, or null */
  means: (number | null)[];
};

export function summarize(layout: PresLayout, pages: ReviewPage[]): PresenterSummary[] {
  return layout.columns.map(({ presenter }, ci) => {
    let n = 0;
    const sums = layout.questions.map(() => ({ s: 0, k: 0 }));
    for (const p of pages) {
      let any = false;
      layout.questions.forEach((_, qi) => {
        const v = cellValue(layout, qi, p.edited[qi]![ci]!);
        if (v == null || Number.isNaN(v)) return;
        any = true;
        sums[qi]!.s += v;
        sums[qi]!.k += 1;
      });
      if (any) n++;
    }
    return { presenter, n, means: sums.map(({ s, k }) => (k ? s / k : null)) };
  });
}

export function summaryCsv(layout: PresLayout, pages: ReviewPage[]): string {
  const header = ['date', 'presenter', 'n_reviews', ...layout.questions.map(x => `mean_${x.id}`)];
  const lines = [header.join(',')];
  for (const s of summarize(layout, pages)) {
    lines.push([layout.date, q(s.presenter), String(s.n),
      ...s.means.map(m => (m == null ? '' : m.toFixed(3)))].join(','));
  }
  return lines.join('\n') + '\n';
}
