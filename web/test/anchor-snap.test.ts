/**
 * Margin robustness: sheets whose column anchors sit somewhere other than
 * the template's nominal positions (shifted margins, compressed spacing,
 * re-flowed templates) must still read correctly, because the scanner snaps
 * its predicted anchor positions to the discs actually printed on the page.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { cvReady } from '../src/cv/opencv-loader';
import { analyzeImage } from '../src/cv/pipeline';
import { LAYOUT_50Q } from '../src/types';
import { everyQuestionAnswered, renderSheet, type SheetSpec } from './synthetic';

beforeAll(async () => {
  await cvReady();
});

async function run(spec: SheetSpec) {
  return analyzeImage(renderSheet(spec), LAYOUT_50Q);
}

function expectAllDetected(
  answers: Map<number, ReadonlyArray<number>>,
  detected: Map<number, Set<string>>,
  numQuestions: number,
) {
  const wrong: string[] = [];
  for (let q = 1; q <= numQuestions; q++) {
    const want = [...(answers.get(q) ?? [])].map(i => 'abcdefghij'[i]).sort().join('');
    const got = [...(detected.get(q) ?? [])].sort().join('');
    if (want !== got) wrong.push(`Q${q}: want "${want}" got "${got}"`);
  }
  expect(wrong, wrong.slice(0, 10).join('; ')).toEqual([]);
}

describe('anchor snapping to printed discs', () => {
  it('reads a sheet whose columns are shifted 3mm right of nominal', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      anchorXFirstMm: 33,
    });
    expect(result.gridParams.markersUsed).toBe(true);
    expectAllDetected(answers, result.answers, 50);
  });

  it('reads a sheet with compressed column spacing (up to 6mm drift)', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      anchorXRightEdgeMm: 177,
    });
    expectAllDetected(answers, result.answers, 50);
  });

  it('reads a shifted sheet marked with faint pencil', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      anchorXFirstMm: 32.5, fillDarkness: 0.3, fillRadiusMm: 1.5,
    });
    expectAllDetected(answers, result.answers, 50);
  });
});
