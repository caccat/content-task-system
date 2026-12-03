import assert from 'node:assert/strict';
import test from 'node:test';
import { deadlineTargetsForGroups, isFullyPublishedTask, updateTaskDeadlines } from '../../src/utils/batchTaskDeadline.ts';

test('selected groups use only visible articles, deduplicate tasks, and skip fully published tasks', () => {
  const groups = [
    { city: '上海', promptType: 'p1', articles: [{ task_id: 't1' }, { task_id: 't1' }, { task_id: 't2' }, { task_id: 't4' }] },
    { city: '北京', promptType: 'p1', articles: [{ task_id: 't3' }] },
  ];
  const tasks = [
    { id: 't1', quantity: 2, articles: [{ status: 'published' }, { status: 'draft' }] },
    { id: 't2', quantity: 1, articles: [{ status: 'published' }] },
    { id: 't3', quantity: 1, articles: [{ status: 'draft' }] },
  ];
  assert.deepEqual(deadlineTargetsForGroups(groups, ['上海-p1'], tasks), { targetIds: ['t1'], skippedCompletedIds: ['t2'], missingIds: ['t4'] });
  assert.deepEqual(deadlineTargetsForGroups(groups, ['不存在'], tasks), { targetIds: [], skippedCompletedIds: [], missingIds: [] });
  assert.equal(isFullyPublishedTask(tasks[0]), false);
  assert.equal(isFullyPublishedTask(tasks[1]), true);
});

test('deadline updates keep partial failures visible and continue with remaining tasks', async () => {
  const attempted: string[] = [];
  const result = await updateTaskDeadlines(['t1', 't2', 't3'], '2026-12-10', async (taskId, deadline) => {
    attempted.push(`${taskId}:${deadline}`);
    if (taskId === 't2') throw new Error('数据库暂不可用');
    return 'updated';
  });
  assert.deepEqual(attempted, ['t1:2026-12-10', 't2:2026-12-10', 't3:2026-12-10']);
  assert.deepEqual(result.updatedIds, ['t1', 't3']);
  assert.deepEqual(result.skippedCompletedIds, []);
  assert.deepEqual(result.failures, [{ taskId: 't2', error: '数据库暂不可用' }]);
});

test('an empty selection performs no writes', async () => {
  let calls = 0;
  const result = await updateTaskDeadlines([], '2026-12-10', async () => { calls++; return 'updated'; });
  assert.equal(calls, 0);
  assert.deepEqual(result, { updatedIds: [], skippedCompletedIds: [], failures: [] });
});

test('a task completed after selection is rechecked and reported as skipped', async () => {
  const result = await updateTaskDeadlines(['t1', 't2'], '2026-12-10', async id => id === 't2' ? 'skipped_completed' : 'updated');
  assert.deepEqual(result, { updatedIds: ['t1'], skippedCompletedIds: ['t2'], failures: [] });
});
