import assert from 'node:assert/strict';
import test from 'node:test';
import { articleDifferences, articleTextBlocks, hashArticleContent, reviewLabel, runReviewOperation, type ReviewEvent } from '../../src/utils/articleReview.ts';

test('records changed paragraphs with before and after positions', () => {
  const changes = articleDifferences('<h1>原标题</h1><p>保留</p><p>旧内容</p><p>结尾</p>', '<h1>新标题</h1><p>保留</p><p>新内容</p><p>结尾</p>');
  assert.deepEqual(changes, [
    { beforeStart: 1, afterStart: 1, before: ['原标题'], after: ['新标题'] },
    { beforeStart: 3, afterStart: 3, before: ['旧内容'], after: ['新内容'] },
  ]);
});

test('decodes article text and detects formatting-only changes from original HTML', () => {
  assert.deepEqual(articleTextBlocks('<p>甲&nbsp;&amp;&nbsp;乙</p><p>第三&#x6bb5;</p>'), ['甲 & 乙', '第三段']);
  assert.deepEqual(articleDifferences('<p>相同</p>', '<strong>相同</strong>'), []);
  assert.notEqual('<p>相同</p>', '<strong>相同</strong>');
});

test('large articles use a bounded comparison and still locate the edited section', () => {
  const original = Array.from({ length: 220 }, (_, index) => `<p>第 ${index + 1} 段</p>`).join('');
  const updated = original.replace('<p>第 110 段</p>', '<p>第 110 段，已修正</p>');
  assert.deepEqual(articleDifferences(original, updated), [{ beforeStart: 110, afterStart: 110, before: ['第 110 段'], after: ['第 110 段，已修正'] }]);
});

test('feedback becomes ready for another review only when content changes', async () => {
  const content = '<p>原稿</p>';
  const event: ReviewEvent = {
    id: 'one', articleId: 'article', kind: 'feedback', state: 'completed', createdAt: new Date().toISOString(),
    comment: '请补充证据', beforeContent: content, afterContent: content,
    contentHash: await hashArticleContent(content), articleUpdatedAt: new Date().toISOString(), error: null,
  };
  assert.equal(reviewLabel(event, event.contentHash !== await hashArticleContent(content)), '已提修改意见 · 待修改');
  assert.equal(reviewLabel(event, event.contentHash !== await hashArticleContent('<p>已补证据</p>')), '内容再次修改 · 待复审');
  assert.equal(reviewLabel({ ...event, state: 'failed' }, false), '审核操作失败');
});

test('article write failure leaves a visible failed review event', async () => {
  const event: ReviewEvent = { id: 'one', articleId: 'article', kind: 'edit', state: 'pending', createdAt: '', comment: '', beforeContent: '旧', afterContent: '新', contentHash: '', articleUpdatedAt: 'old-version', error: null };
  const states: string[] = [];
  await assert.rejects(runReviewOperation(event, {
    append: async () => { states.push('pending'); },
    updateArticle: async () => { throw new Error('并发版本冲突'); },
    finish: async (_, state, __, error) => { states.push(`${state}:${error}`); },
  }), /并发版本冲突/);
  assert.deepEqual(states, ['pending', 'failed:并发版本冲突']);
});

test('record completion failure reports that the article was already saved', async () => {
  const event: ReviewEvent = { id: 'one', articleId: 'article', kind: 'ready', state: 'pending', createdAt: '', comment: '', beforeContent: '正文', afterContent: '正文', contentHash: '', articleUpdatedAt: 'old-version', error: null };
  await assert.rejects(runReviewOperation(event, {
    append: async () => {},
    updateArticle: async () => 'new-version',
    finish: async () => { throw new Error('数据库暂时不可用'); },
  }), /文章已保存，但审核记录仍待确认/);
});
