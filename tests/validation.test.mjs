import test from 'node:test';
import assert from 'node:assert/strict';
import {validateBranchInput} from '../src/validation.js';

test('accepts a chapter inside the book and a positive word count', () => {
  assert.doesNotThrow(() => validateBranchInput({forkChapter: 1, chapterCount: 12, chapterWords: 1200}));
  assert.doesNotThrow(() => validateBranchInput({forkChapter: 12, chapterCount: 12, chapterWords: 1}));
});

test('rejects chapter 0, negative chapters and chapters past the end', () => {
  for (const forkChapter of [0, -1, 13]) {
    assert.throws(
      () => validateBranchInput({forkChapter, chapterCount: 12, chapterWords: 1200}),
      /第 1 章到第 12 章/,
    );
  }
});

test('rejects a book without chapters', () => {
  assert.throws(
    () => validateBranchInput({forkChapter: 1, chapterCount: 0, chapterWords: 1200}),
    /没有可用的章节/,
  );
});

test('rejects a zero, negative or fractional word count', () => {
  for (const chapterWords of [0, -100, 12.5]) {
    assert.throws(
      () => validateBranchInput({forkChapter: 1, chapterCount: 12, chapterWords}),
      /正整数/,
    );
  }
});

test('accepts an optional rejoin chapter after the fork and within the book', () => {
  for (const rejoinChapter of [null, undefined, 2, 12]) {
    assert.doesNotThrow(() => validateBranchInput({forkChapter: 1, chapterCount: 12, chapterWords: 1200, rejoinChapter}));
  }
});

test('rejects a rejoin chapter at or before the fork, or beyond the book', () => {
  for (const rejoinChapter of [0, 1, -2, 13, 2.5]) {
    assert.throws(
      () => validateBranchInput({forkChapter: 1, chapterCount: 12, chapterWords: 1200, rejoinChapter}),
      /接回章节必须在第 2 章到第 12 章之间/,
    );
  }
});
