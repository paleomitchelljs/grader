/**
 * Fill-opacity robustness: pages marked with faint pencil, mixed pen/pencil,
 * and blank pages must all read correctly via the page-adaptive threshold.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { adaptiveThreshold } from '../src/cv/bubbles';
import { cvReady } from '../src/cv/opencv-loader';
import { analyzeImage } from '../src/cv/pipeline';
import { LAYOUT_50Q } from '../src/types';
import { everyQuestionAnswered, renderSheet, type SheetSpec } from './synthetic';

beforeAll(async () => {
  await cvReady();
});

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

async function run(spec: SheetSpec) {
  return analyzeImage(renderSheet(spec), LAYOUT_50Q);
}

describe('adaptive fill threshold', () => {
  it('reads faint pencil marks that the absolute threshold would miss', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      fillDarkness: 0.28, fillRadiusMm: 1.4,
    });
    expect(result.effectiveThreshold).toBeLessThan(LAYOUT_50Q.fillThreshold);
    expectAllDetected(answers, result.answers, 50);
  });

  it('reads mixed pen and faint-pencil marks on the same page', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const byQ = new Map<number, number>();
    for (let q = 1; q <= 50; q++) byQ.set(q, q % 2 === 0 ? 0.85 : 0.3);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      fillDarknessByQ: byQ, fillRadiusMm: 1.5,
    });
    expectAllDetected(answers, result.answers, 50);
  });

  it('does not hallucinate marks on a blank sheet', async () => {
    const result = await run({ numQuestions: 50, numColumns: 3, numChoices: 6 });
    const selectedCount = [...result.answers.values()].filter(s => s.size > 0).length;
    expect(selectedCount).toBe(0);
    // Blank page has no fill contrast, so the absolute threshold applies.
    expect(result.effectiveThreshold).toBe(LAYOUT_50Q.fillThreshold);
  });

  it('reads faint marks on a noisy scan', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      fillDarkness: 0.32, fillRadiusMm: 1.5, noise: 10, seed: 11,
    });
    expectAllDetected(answers, result.answers, 50);
  });

  it('still reads dark pen exactly as before (threshold never raised)', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers, fillDarkness: 0.9,
    });
    expect(result.effectiveThreshold).toBeLessThanOrEqual(LAYOUT_50Q.fillThreshold);
    expectAllDetected(answers, result.answers, 50);
  });
});

describe('adaptiveThreshold unit behavior', () => {
  it('falls back to absolute with too few samples', () => {
    expect(adaptiveThreshold([0.1, 0.5], 0.14)).toBe(0.14);
  });

  it('falls back to absolute when no contrast exists', () => {
    const flat = Array.from({ length: 300 }, () => 0.03);
    expect(adaptiveThreshold(flat, 0.14)).toBe(0.14);
  });

  it('drops below absolute for a faint-marks distribution', () => {
    // 250 empties around 0.03, 50 faint marks around 0.12
    const d = [
      ...Array.from({ length: 250 }, (_, i) => 0.02 + 0.02 * (i / 250)),
      ...Array.from({ length: 50 }, (_, i) => 0.11 + 0.02 * (i / 50)),
    ];
    const t = adaptiveThreshold(d, 0.14);
    expect(t).toBeLessThan(0.14);
    expect(t).toBeGreaterThan(0.045);  // safely above the empty cluster
    expect(t).toBeLessThan(0.11);      // safely below the faint-mark cluster
  });

  it('never raises the threshold above the absolute cutoff', () => {
    // Dark pen: empties 0.03, marks 0.8
    const d = [
      ...Array.from({ length: 250 }, () => 0.03),
      ...Array.from({ length: 50 }, () => 0.8),
    ];
    expect(adaptiveThreshold(d, 0.14)).toBeLessThanOrEqual(0.14);
  });
});
