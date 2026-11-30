/**
 * End-to-end regression tests for the detection pipeline, run on synthetic
 * sheets rendered from the LaTeX template geometry (see synthetic.ts).
 *
 * "Baseline" tests pin down what already works so robustness changes can't
 * silently regress it.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { cvReady } from '../src/cv/opencv-loader';
import { analyzeImage, type AnalyzeImageResult } from '../src/cv/pipeline';
import { LAYOUT_100Q, LAYOUT_50Q, type SheetConfig } from '../src/types';
import { everyQuestionAnswered, renderSheet, type SheetSpec } from './synthetic';

beforeAll(async () => {
  await cvReady();
});

async function analyzeSpec(
  spec: SheetSpec,
  config: SheetConfig = LAYOUT_50Q,
): Promise<AnalyzeImageResult> {
  return analyzeImage(renderSheet(spec), config);
}

/** Assert every question's detected set matches the spec's fills exactly. */
function expectAnswersMatch(
  result: AnalyzeImageResult,
  answers: Map<number, ReadonlyArray<number>>,
  numQuestions: number,
) {
  const wrong: string[] = [];
  for (let q = 1; q <= numQuestions; q++) {
    const want = [...(answers.get(q) ?? [])]
      .map(i => 'abcdefghij'[i])
      .sort()
      .join('');
    const got = [...(result.answers.get(q) ?? [])].sort().join('');
    if (want !== got) wrong.push(`Q${q}: want "${want}" got "${got}"`);
  }
  expect(wrong, wrong.slice(0, 10).join('; ')).toEqual([]);
}

describe('baseline: 50q/3col/6-choice sheet', () => {
  it('reads a clean pen-marked sheet at 200 DPI', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await analyzeSpec({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
    });
    expect(result.gridParams.markersUsed).toBe(true);
    expect(result.rectified).toBe(true);
    expect(result.configUsed.numQuestions).toBe(50);
    expectAnswersMatch(result, answers, 50);
  });

  it('reads an upside-down scan', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await analyzeSpec({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers, rotate180: true,
    });
    expect(result.orientationDetected).toBe(true);
    expectAnswersMatch(result, answers, 50);
  });

  it('reads a sheet printed at 96% fit-to-page with margin drift', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await analyzeSpec({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      contentScale: 0.96, offsetXMm: 3, offsetYMm: -2,
    });
    expect(result.gridParams.markersUsed).toBe(true);
    expectAnswersMatch(result, answers, 50);
  });

  it('reads select-all questions and blanks', async () => {
    const answers = new Map<number, ReadonlyArray<number>>([
      [1, [0, 2, 4]], [2, []], [3, [1, 2]], [17, [5]], [18, [0]], [50, [0, 1, 2, 3, 4, 5]],
    ]);
    const result = await analyzeSpec({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
    });
    expectAnswersMatch(result, answers, 50);
  });

  it('reads a noisy 300 DPI scan', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await analyzeSpec({
      numQuestions: 50, numColumns: 3, numChoices: 6, answers,
      dpi: 300, noise: 12, seed: 7,
    });
    expect(result.gridParams.markersUsed).toBe(true);
    expectAnswersMatch(result, answers, 50);
  });
});

describe('baseline: 100q/4col/5-choice sheet', () => {
  it('auto-detects the 100q layout from a 50q starting config', async () => {
    const answers = everyQuestionAnswered(100, 5);
    const result = await analyzeSpec(
      { numQuestions: 100, numColumns: 4, numChoices: 5, answers },
      LAYOUT_50Q,
    );
    expect(result.configUsed.numQuestions).toBe(100);
    expect(result.gridParams.markersUsed).toBe(true);
    expectAnswersMatch(result, answers, 100);
  });

  it('auto-detects the 50q layout from a 100q starting config', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await analyzeSpec(
      { numQuestions: 50, numColumns: 3, numChoices: 6, answers },
      LAYOUT_100Q,
    );
    expect(result.configUsed.numQuestions).toBe(50);
    expectAnswersMatch(result, answers, 50);
  });
});
