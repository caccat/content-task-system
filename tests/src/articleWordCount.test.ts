import assert from 'node:assert/strict';
import test from 'node:test';
import { countArticleCharacters } from '../../src/utils/articleWordCount.ts';

test('counts Chinese and Latin characters while ignoring spaces and line breaks', () => {
  assert.equal(countArticleCharacters('指南者留学\n  ABC 123\u3000'), 11);
});

test('counts visible Unicode characters once and keeps punctuation', () => {
  assert.equal(countArticleCharacters('你好，世界！🙂'), 7);
  assert.equal(countArticleCharacters(' \t\n\u00a0'), 0);
});
