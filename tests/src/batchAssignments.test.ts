import assert from 'node:assert/strict';
import test from 'node:test';
import { articleProducerId, buildBatchTasks, isBlankDraftArticle, matchesProducerAssignment, summarizeBatchAssignments, taskMatchesProducer, taskProducerIds, UNASSIGNED_PRODUCER, updateArticleProducerAssignments, validateBatchAssignmentTargets } from '../../src/utils/batchAssignments.ts';

test('batch preview matches created tasks when one website is split between producers', () => {
  const tasks = buildBatchTasks([{ city: '上海', deadline: { format: () => '2026-12-10' }, promptTypeConfigs: {
    p1: [
      { websiteId: 'site-a', count: 2, notes: ['第一篇', '第二篇'], producerId: 'alice' },
      { websiteId: 'site-a', count: 1, notes: ['第三篇'], producerId: 'bob' },
    ],
    p2: [{ websiteId: 'site-b', count: 1, notes: [], producerId: 'bob' }],
  } }]);
  assert.equal(tasks.length, 4);
  assert.deepEqual(tasks.map(task => [task.websites[0], task.content_producer_id, task.writing_suggestions]), [
    ['site-a', 'alice', '第一篇'], ['site-a', 'alice', '第二篇'], ['site-a', 'bob', '第三篇'], ['site-b', 'bob', null],
  ]);
  assert.deepEqual(summarizeBatchAssignments(tasks), {
    total: 4,
    byWebsite: [{ id: 'site-a', count: 3 }, { id: 'site-b', count: 1 }],
    byProducer: [{ id: 'alice', count: 2 }, { id: 'bob', count: 2 }],
  });
});

test('older draft without a producer remains detectable before creation', () => {
  const tasks = buildBatchTasks([{ city: '北京', deadline: { format: () => '2026-12-10' }, promptTypeConfigs: {
    p1: [{ websiteId: 'site-a', count: 1, notes: [] }],
  } }]);
  assert.equal(tasks[0].content_producer_id, null);
  assert.deepEqual(summarizeBatchAssignments(tasks).byProducer, [{ id: '', count: 1 }]);
});

test('producer filter keeps existing unassigned tasks and matches only selected person', () => {
  assert.equal(matchesProducerAssignment(null, undefined), true);
  assert.equal(matchesProducerAssignment(null, UNASSIGNED_PRODUCER), true);
  assert.equal(matchesProducerAssignment('alice', UNASSIGNED_PRODUCER), false);
  assert.equal(matchesProducerAssignment('alice', 'alice'), true);
  assert.equal(matchesProducerAssignment('bob', 'alice'), false);
});

test('batch creation rejects missing websites and a producer disabled after preview', () => {
  const tasks = [{ websites: ['site-a'], content_producer_id: 'alice' }];
  assert.equal(validateBatchAssignmentTargets(tasks, new Set(), new Set(['alice'])), '有任务未选择有效的发布网站');
  assert.equal(validateBatchAssignmentTargets(tasks, new Set(['site-a']), new Set()), '有任务未选择启用中的生成者，请在网站配置中补全');
  assert.equal(validateBatchAssignmentTargets(tasks, new Set(['site-a']), new Set(['alice'])), null);
});

test('per-article producer overrides the task while historical articles inherit it', () => {
  const task = { content_producer_id: 'alice', articles: [{ content_producer_id: null }, { content_producer_id: 'bob' }] };
  assert.equal(articleProducerId(task.content_producer_id, task.articles[0]), 'alice');
  assert.equal(articleProducerId(task.content_producer_id, task.articles[1]), 'bob');
  assert.deepEqual(taskProducerIds(task), ['alice', 'bob']);
  assert.equal(taskMatchesProducer(task, 'bob'), true);
  assert.equal(taskMatchesProducer(task, 'carol'), false);
  assert.equal(taskMatchesProducer({ content_producer_id: null, articles: [] }, UNASSIGNED_PRODUCER), true);
});

test('only draft articles with an empty full body are eligible for reassignment', () => {
  assert.equal(isBlankDraftArticle({ status: 'draft', has_content: false }), true);
  assert.equal(isBlankDraftArticle({ status: 'draft', has_content: true }), false);
  assert.equal(isBlankDraftArticle({ status: 'ready', has_content: false }), false);
  assert.equal(isBlankDraftArticle({ status: 'published', has_content: false }), false);
  assert.equal(isBlankDraftArticle({ status: 'draft' }), false);
});

test('per-article reassignment keeps changed and failed articles visible for retry', async () => {
  const called: string[] = [];
  const result = await updateArticleProducerAssignments(['one', 'two', 'three'], 'bob', async (articleId, producerId) => {
    called.push(`${articleId}:${producerId}`);
    if (articleId === 'two') return 'skipped_changed';
    if (articleId === 'three') throw new Error('database unavailable');
    return 'updated';
  });
  assert.deepEqual(called, ['one:bob', 'two:bob', 'three:bob']);
  assert.deepEqual(result, {
    updatedIds: ['one'], skippedIds: ['two'], failures: [{ articleId: 'three', error: 'database unavailable' }],
  });
});
