/**
 * BIO202 presentation peer-review sheet scanner.
 *
 * The real-scan suite runs only when PRES_SCAN_DIR (a folder of P5 .pgm page
 * renders, e.g. `pdftoppm -r 200 -gray scan.pdf dir/pg`) and PRES_LAYOUT (the
 * sheet's layout JSON) are set, so no student scans ever need to live in the
 * repo. Set PRES_DUMP=1 to print every page's reading.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { cvReady } from '../src/cv/opencv-loader';
import { numericValue, parseClassList, parsePresLayout } from '../src/presentations/layout';
import { reviewsCsv, summarize } from '../src/presentations/output';
import { pageThreshold, readCell, scanPresentationPage } from '../src/presentations/scan';

beforeAll(async () => {
  await cvReady();
});

describe('class list + values', () => {
  it('takes the first tab field and dedupes', () => {
    expect(parseClassList('Zed A\tDec 4\nAmy B\n\nAmy B\tDec 2\n')).toEqual(['Amy B', 'Zed A']);
  });
  it('maps Y/N to 1/0', () => {
    expect([numericValue('Y'), numericValue('N'), numericValue(7)]).toEqual([1, 0, 7]);
  });
});

describe('readCell', () => {
  it('picks the single mark', () => {
    expect(readCell([0.05, 0.06, 0.7, 0.05], 0.3)).toEqual({ valueIdx: 2, flag: null });
  });
  it('flags blanks and faint marks', () => {
    expect(readCell([0.05, 0.06], 0.3)).toEqual({ valueIdx: null, flag: 'blank' });
    expect(readCell([0.05, 0.25], 0.3)).toEqual({ valueIdx: null, flag: 'faint mark' });
  });
  it('resolves multiple marks to the darkest but flags them', () => {
    expect(readCell([0.5, 0.05, 0.8], 0.3)).toEqual({ valueIdx: 2, flag: '2 marks' });
  });
});

describe('output', () => {
  const layout = parsePresLayout(JSON.stringify({
    date: '2026-01-01', anchor: { x: 10, y: 10 },
    fiducials: [{ x: 200, y: 10 }, { x: 10, y: 260 }, { x: 200, y: 260 }],
    columns: [{ col: 0, presenter: 'Pat Q' }, { col: 1, presenter: 'Sam R' }, { col: 2, presenter: null }],
    questions: [
      { id: 'overall', values: [0, 1, 2], bubbles: { 0: [], 1: [] } },
      { id: 'final', values: ['Y', 'N'], bubbles: { 0: [], 1: [] } },
    ],
  }));
  const pages = [
    { pageNum: 1, reviewer: 'Ann, B', edited: [[2, null], [0, null]] },
    { pageNum: 2, reviewer: null, edited: [[1, 0], [1, 0]] },
  ];
  it('skips unused columns and fully blank presenter rows; Y/N becomes 1/0', () => {
    expect(reviewsCsv(layout, pages)).toBe(
      'date,page,reviewer,presenter,overall,final\n' +
      '2026-01-01,1,"Ann, B",Pat Q,2,1\n' +
      '2026-01-01,2,,Pat Q,1,0\n' +
      '2026-01-01,2,,Sam R,0,1\n');
  });
  it('averages per presenter over reviewers who marked the item', () => {
    expect(summarize(layout, pages)).toEqual([
      { presenter: 'Pat Q', n: 2, means: [1.5, 0.5] },
      { presenter: 'Sam R', n: 1, means: [0, 1] },
    ]);
  });
});

function readPgm(path: string): ImageData {
  const buf = readFileSync(path);
  const header: string[] = [];
  let pos = 0;
  while (header.length < 4) {
    while (/\s/.test(String.fromCharCode(buf[pos]!))) pos++;
    let tok = '';
    while (!/\s/.test(String.fromCharCode(buf[pos]!))) tok += String.fromCharCode(buf[pos++]!);
    header.push(tok);
  }
  pos++;
  if (header[0] !== 'P5') throw new Error(`${path}: not a binary PGM`);
  const w = Number(header[1]);
  const h = Number(header[2]);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = buf[pos + i]!;
    rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255;
  }
  return new ImageData(rgba, w, h);
}

function rotate180(img: ImageData): ImageData {
  const out = new Uint8ClampedArray(img.data.length);
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) out.set(img.data.subarray(i * 4, i * 4 + 4), (n - 1 - i) * 4);
  return new ImageData(out, img.width, img.height);
}

const scanDir = process.env.PRES_SCAN_DIR;
const layoutPath = process.env.PRES_LAYOUT;

describe.skipIf(!scanDir || !layoutPath)('real scan', () => {
  const layout = layoutPath ? parsePresLayout(readFileSync(layoutPath, 'utf8')) : null!;
  const files = scanDir ? readdirSync(scanDir).filter(f => f.endsWith('.pgm')).sort() : [];

  it('finds fiducials and reads every cell on every page', () => {
    let flagged = 0;
    let cells = 0;
    for (const f of files) {
      const scan = scanPresentationPage(readPgm(join(scanDir!, f)), layout);
      expect(scan.fiducialsFound, f).toBe(true);
      const thr = pageThreshold(scan);
      const rows: string[] = [];
      layout.questions.forEach((q, qi) => {
        const cellsTxt = layout.columns.map(({ col }) => {
          const vals = scan.darkness[qi]!.get(col)!;
          const r = readCell(vals, thr);
          cells++;
          if (r.flag) flagged++;
          const v = r.valueIdx == null ? '-' : String(q.values[r.valueIdx]);
          return (v + (r.flag ? '!' : '')).padStart(4) +
            (process.env.PRES_DUMP === '2' ? ` [${vals.map(x => x.toFixed(2)).join(' ')}]` : '');
        });
        rows.push(`  ${q.id.padEnd(11)}${cellsTxt.join(' ')}`);
      });
      if (process.env.PRES_DUMP) console.log(`${f} thr=${thr.toFixed(2)}\n${rows.join('\n')}`);
    }
    console.log(`${files.length} pages, ${cells} cells, ${flagged} flagged`);
  });

  it('reads an upside-down page the same as upright', () => {
    const img = readPgm(join(scanDir!, files[0]!));
    const a = scanPresentationPage(img, layout);
    const b = scanPresentationPage(rotate180(img), layout);
    expect(b.fiducialsFound).toBe(true);
    const ta = pageThreshold(a);
    const tb = pageThreshold(b);
    layout.questions.forEach((_, qi) => {
      for (const { col } of layout.columns) {
        expect(readCell(b.darkness[qi]!.get(col)!, tb).valueIdx)
          .toBe(readCell(a.darkness[qi]!.get(col)!, ta).valueIdx);
      }
    });
  });
});
