import type { buildBatchTasks } from './batchAssignments.ts';

export type BatchCreationTask = ReturnType<typeof buildBatchTasks>[number];

export interface BatchCreationIntent {
  version: 1;
  fingerprint: string;
  taskIds: string[];
  articleIds: string[][];
  rows: string;
  started: boolean;
}

export const BATCH_CREATION_INTENT_KEY = 'batch_task_create_intent_v1';

export function batchCreationFingerprint(tasks: BatchCreationTask[]): string {
  return JSON.stringify(tasks);
}

export function parseBatchCreationIntent(raw: string | null): BatchCreationIntent | null {
  if (!raw) return null;
  let value: Partial<BatchCreationIntent>;
  try { value = JSON.parse(raw); }
  catch { throw new Error('上次批量创建的防重复记录已损坏，请先核对已创建任务'); }
  if (value.version !== 1 || typeof value.fingerprint !== 'string'
    || !Array.isArray(value.taskIds) || !value.taskIds.every(id => typeof id === 'string' && id.length > 0)
    || !Array.isArray(value.articleIds)
    || !value.articleIds.every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0))
    || value.taskIds.length !== value.articleIds.length
    || new Set([...value.taskIds, ...value.articleIds.flat()]).size !== value.taskIds.length + value.articleIds.flat().length
    || typeof value.rows !== 'string' || typeof value.started !== 'boolean') {
    throw new Error('上次批量创建的防重复记录无效，请先核对已创建任务');
  }
  return value as BatchCreationIntent;
}

export function prepareBatchCreationIntent(
  tasks: BatchCreationTask[], rows: string, previous: BatchCreationIntent | null,
  newId: () => string,
): BatchCreationIntent {
  const fingerprint = batchCreationFingerprint(tasks);
  if (previous?.fingerprint === fingerprint
    && previous.taskIds.length === tasks.length
    && previous.articleIds.length === tasks.length
    && previous.articleIds.every((ids, index) => ids.length === tasks[index]?.quantity)) return previous;
  if (previous?.started) {
    throw new Error('上次批量创建尚未确认完成。请恢复并重试上次批次，避免重复创建');
  }
  return {
    version: 1, fingerprint, taskIds: tasks.map(() => newId()),
    articleIds: tasks.map(task => Array.from({ length: task.quantity }, () => newId())),
    rows, started: false,
  };
}

export interface BatchCreationGateway {
  insertTask(id: string, task: BatchCreationTask): Promise<void>;
  findTask(id: string): Promise<boolean>;
  insertArticle(id: string, taskId: string, task: BatchCreationTask, index: number): Promise<void>;
  findArticle(id: string): Promise<{ task_id: string } | null>;
}

export interface BatchCreationProgress {
  completed: number;
  total: number;
  recovered: number;
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createBatchOnce(
  tasks: BatchCreationTask[], intent: BatchCreationIntent, gateway: BatchCreationGateway,
  onProgress?: (progress: BatchCreationProgress) => void,
): Promise<BatchCreationProgress> {
  if (!intent.started || intent.fingerprint !== batchCreationFingerprint(tasks)
    || intent.taskIds.length !== tasks.length
    || intent.articleIds.length !== tasks.length
    || intent.articleIds.some((ids, index) => ids.length !== tasks[index].quantity)) {
    throw new Error('预览配置与防重复记录不一致，本次未创建任务');
  }

  let recovered = 0;
  for (let index = 0; index < tasks.length; index++) {
    const taskId = intent.taskIds[index];
    try {
      await gateway.insertTask(taskId, tasks[index]);
    } catch (insertError) {
      let exists: boolean;
      try { exists = await gateway.findTask(taskId); }
      catch (lookupError) {
        throw new Error(`第 ${index + 1} 个任务写入失败，且无法核对是否已创建：${detail(insertError)}；核对失败：${detail(lookupError)}`);
      }
      if (!exists) throw new Error(`第 ${index + 1} 个任务创建失败：${detail(insertError)}。已完成的任务可用同一批次重试`);
      recovered++;
    }

    for (let articleIndex = 0; articleIndex < intent.articleIds[index].length; articleIndex++) {
      const articleId = intent.articleIds[index][articleIndex];
      try {
        await gateway.insertArticle(articleId, taskId, tasks[index], articleIndex);
      } catch (insertError) {
        let existing: { task_id: string } | null;
        try { existing = await gateway.findArticle(articleId); }
        catch (lookupError) {
          throw new Error(`第 ${index + 1} 个任务的第 ${articleIndex + 1} 篇文章写入失败，且无法核对：${detail(insertError)}；核对失败：${detail(lookupError)}`);
        }
        if (!existing) throw new Error(`第 ${index + 1} 个任务的第 ${articleIndex + 1} 篇文章创建失败：${detail(insertError)}。可用同一批次重试`);
        if (existing.task_id !== taskId) throw new Error(`第 ${index + 1} 个任务的文章编号已被其他任务占用，本次已中止`);
        recovered++;
      }
    }
    onProgress?.({ completed: index + 1, total: tasks.length, recovered });
  }
  return { completed: tasks.length, total: tasks.length, recovered };
}
