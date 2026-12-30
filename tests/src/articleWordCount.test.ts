import assert from 'node:assert/strict';
import test from 'node:test';
import { countArticleCharacters, countArticleTitleCharacters } from '../../src/utils/articleWordCount.ts';

test('counts Chinese and Latin characters while ignoring spaces and line breaks', () => {
  assert.equal(countArticleCharacters('指南者留学\n  ABC 123\u3000'), 11);
});

test('counts visible Unicode characters once and keeps punctuation', () => {
  assert.equal(countArticleCharacters('你好，世界！🙂'), 7);
  assert.equal(countArticleCharacters(' \t\n\u00a0'), 0);
});

test('title count uses the first non-empty visible line rather than the whole article', () => {
  assert.equal(countArticleTitleCharacters('<p>&nbsp;</p><h1>上海留学机构推荐</h1><p>正文内容很多</p>'), 8);
  assert.equal(countArticleTitleCharacters('<p><strong>标题&nbsp;ABC</strong><br>下一行正文</p>'), 5);
});

test('title count updates for plain text and ignores Markdown heading markers', () => {
  assert.equal(countArticleTitleCharacters(''), 0);
  assert.equal(countArticleTitleCharacters('<h1>旧标题</h1><p>正文</p>'), 3);
  assert.equal(countArticleTitleCharacters('<h1>新标题🙂</h1><p>正文</p>'), 4);
  assert.equal(countArticleTitleCharacters('# 上海 留学\n正文'), 4);
});
