import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBatchTasks } from '../../src/utils/batchAssignments.ts';
import { createBatchOnce, parseBatchCreationIntent, prepareBatchCreationIntent, type BatchCreationGateway } from '../../src/utils/batchCreation.ts';

const tasks = buildBatchTasks([{ city: '上海', deadline: { format: () => '2026-12-23' }, promptTypeConfigs: {
  prompt: [{ websiteId: 'site', count: 2, notes: ['第一篇', '第二篇'], producerId: 'alice' }],
} }]);

function intent() {
  let next = 0;
  return { ...prepareBatchCreationIntent(tasks, '{}', null, () => `id-${++next}`), started: true };
}

function gateway() {
  const taskIds = new Set<string>();
  const articles = new Map<string, string>();
  let failNextTask = false;
  let timeoutAfterArticleWrite = false;
  const api: BatchCreationGateway = {
    async insertTask(id) {
      if (failNextTask) { failNextTask = false; throw new Error('network down'); }
      if (taskIds.has(id)) throw new Error('duplicate key');
      taskIds.add(id);
    },
    async findTask(id) { return taskIds.has(id); },
    async insertArticle(id, taskId) {
      if (articles.has(id)) throw new Error('duplicate key');
      articles.set(id, taskId);
      if (timeoutAfterArticleWrite) { timeoutAfterArticleWrite = false; throw new Error('response timeout'); }
    },
    async findArticle(id) { return articles.has(id) ? { task_id: articles.get(id)! } : null; },
  };
  return { api, taskIds, articles, failTaskOnce: () => { failNextTask = true; }, timeoutArticleOnce: () => { timeoutAfterArticleWrite = true; } };
}

test('a failed second task resumes the same batch without recreating the first', async () => {
  const plan = intent();
  const db = gateway();
  let calls = 0;
  const originalInsertTask = db.api.insertTask;
  db.api.insertTask = async (id, task) => {
    calls++;
    if (calls === 2) throw new Error('network down');
    return originalInsertTask(id, task);
  };
  await assert.rejects(createBatchOnce(tasks, plan, db.api), /第 2 个任务创建失败.*network down/);
  assert.equal(db.taskIds.size, 1);
  assert.equal(db.articles.size, 1);
  const resumed = await createBatchOnce(tasks, plan, db.api);
  assert.deepEqual(resumed, { completed: 2, total: 2, recovered: 2 });
  assert.equal(db.taskIds.size, 2);
  assert.equal(db.articles.size, 2);
});

test('a response timeout after writing an article is verified and not written again', async () => {
  const db = gateway();
  db.timeoutArticleOnce();
  const result = await createBatchOnce(tasks, intent(), db.api);
  assert.equal(result.recovered, 1);
  assert.equal(db.taskIds.size, 2);
  assert.equal(db.articles.size, 2);
});

test('overlapping submissions with one intent create one task and article per plan row', async () => {
  const plan = intent();
  const db = gateway();
  const results = await Promise.all([createBatchOnce(tasks, plan, db.api), createBatchOnce(tasks, plan, db.api)]);
  assert.equal(db.taskIds.size, 2);
  assert.equal(db.articles.size, 2);
  assert.ok(results.some(result => result.recovered > 0));
});

test('the same saved batch reuses IDs after a page reload', () => {
  const first = intent();
  const restored = parseBatchCreationIntent(JSON.stringify(first));
  const again = prepareBatchCreationIntent(tasks, '{}', restored, () => { throw new Error('must not allocate a new ID'); });
  assert.deepEqual(again, first);
});

test('changed plans and invalid saved intent stop before any write', async () => {
  const plan = intent();
  const db = gateway();
  assert.throws(() => prepareBatchCreationIntent(tasks.slice(0, 1), '{}', plan, () => 'new'), /上次批量创建尚未确认完成/);
  await assert.rejects(createBatchOnce(tasks.slice(0, 1), plan, db.api), /预览配置与防重复记录不一致/);
  assert.equal(db.taskIds.size, 0);
  assert.throws(() => parseBatchCreationIntent('{broken'), /记录已损坏/);
  assert.throws(() => parseBatchCreationIntent(JSON.stringify({ ...plan, articleIds: ['broken'] })), /记录无效/);
});

test('verification outage is reported instead of assuming a failed insert did nothing', async () => {
  const db = gateway();
  db.failTaskOnce();
  db.api.findTask = async () => { throw new Error('database unavailable'); };
  await assert.rejects(createBatchOnce(tasks, intent(), db.api), /无法核对是否已创建.*database unavailable/);
  assert.equal(db.taskIds.size, 0);
});
