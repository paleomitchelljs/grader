/**
 * Layout generalization: sheets printed from the LaTeX template with
 * question/column/choice counts other than the two named layouts must be
 * detected and read without any manual configuration.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { cvReady } from '../src/cv/opencv-loader';
import { analyzeImage } from '../src/cv/pipeline';
import { LAYOUT_50Q, layoutKey } from '../src/types';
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

describe('generalized layout inference', () => {
  it('reads a 40q/3col/6-choice sheet (ragged tail: 14/13/13 rows)', async () => {
    const answers = everyQuestionAnswered(40, 6);
    const result = await run({ numQuestions: 40, numColumns: 3, numChoices: 6, answers });
    expect(result.configUsed.numQuestions).toBe(40);
    expect(result.configUsed.numChoices).toBe(6);
    expectAllDetected(answers, result.answers, 40);
  });

  it('reads a 30q/3col/4-choice sheet (choice count changes anchor spacing)', async () => {
    const answers = everyQuestionAnswered(30, 4);
    const result = await run({ numQuestions: 30, numColumns: 3, numChoices: 4, answers });
    expect(result.configUsed.numQuestions).toBe(30);
    expect(result.configUsed.numChoices).toBe(4);
    expectAllDetected(answers, result.answers, 30);
  });

  it('reads a 64q/4col/5-choice sheet', async () => {
    const answers = everyQuestionAnswered(64, 5);
    const result = await run({ numQuestions: 64, numColumns: 4, numChoices: 5, answers });
    expect(result.configUsed.numQuestions).toBe(64);
    expect(result.configUsed.numChoices).toBe(5);
    expectAllDetected(answers, result.answers, 64);
  });

  it('reads a 20q/2col/6-choice quiz sheet', async () => {
    const answers = everyQuestionAnswered(20, 6);
    const result = await run({ numQuestions: 20, numColumns: 2, numChoices: 6, answers });
    expect(result.configUsed.numQuestions).toBe(20);
    expect(result.configUsed.numColumns).toBe(2);
    expectAllDetected(answers, result.answers, 20);
  });

  it('reads a 75q/3col/5-choice sheet (tall single-page layout)', async () => {
    const answers = everyQuestionAnswered(75, 5);
    const result = await run({ numQuestions: 75, numColumns: 3, numChoices: 5, answers });
    expect(result.configUsed.numQuestions).toBe(75);
    expectAllDetected(answers, result.answers, 75);
  });

  it('leaves the named 50q layout exactly as configured', async () => {
    const answers = everyQuestionAnswered(50, 6);
    const result = await run({ numQuestions: 50, numColumns: 3, numChoices: 6, answers });
    expect(layoutKey(result.configUsed)).toBe(layoutKey(LAYOUT_50Q));
    expectAllDetected(answers, result.answers, 50);
  });

  it('infers layout on a faint-pencil nonstandard sheet', async () => {
    const answers = everyQuestionAnswered(40, 6);
    const result = await run({
      numQuestions: 40, numColumns: 3, numChoices: 6, answers,
      fillDarkness: 0.3, fillRadiusMm: 1.5,
    });
    expect(result.configUsed.numQuestions).toBe(40);
    expectAllDetected(answers, result.answers, 40);
  });
});
