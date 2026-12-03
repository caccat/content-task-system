import type { Key } from 'react';

export interface VisibleTaskGroup {
  city: string;
  promptType: string;
  articles: Array<{ task_id: string | null | undefined }>;
}

export interface DeadlineTask {
  id: string;
  quantity: number;
  articles: Array<{ status: string }>;
}

export function isFullyPublishedTask(task: DeadlineTask): boolean {
  const publishedCount = task.articles.filter(article => article.status === 'published').length;
  return task.articles.length > 0 && (
    task.articles.every(article => article.status === 'published') || publishedCount >= task.quantity
  );
}

export function deadlineTargetsForGroups(groups: VisibleTaskGroup[], selectedKeys: Key[], tasks: DeadlineTask[]) {
  const selected = new Set(selectedKeys.map(String));
  const visibleIds = [...new Set(groups
    .filter(group => selected.has(`${group.city}-${group.promptType}`))
    .flatMap(group => group.articles.map(article => article.task_id))
    .filter((id): id is string => Boolean(id)))];
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const targetIds: string[] = [];
  const skippedCompletedIds: string[] = [];
  const missingIds: string[] = [];
  for (const id of visibleIds) {
    const task = taskById.get(id);
    if (!task) { missingIds.push(id); continue; }
    if (isFullyPublishedTask(task)) skippedCompletedIds.push(id);
    else targetIds.push(id);
  }
  return { targetIds, skippedCompletedIds, missingIds };
}

export interface DeadlineUpdateFailure {
  taskId: string;
  error: string;
}

export async function updateTaskDeadlines(
  taskIds: string[],
  deadline: string,
  updateOne: (taskId: string, deadline: string) => Promise<'updated' | 'skipped_completed'>,
): Promise<{ updatedIds: string[]; skippedCompletedIds: string[]; failures: DeadlineUpdateFailure[] }> {
  const updatedIds: string[] = [];
  const skippedCompletedIds: string[] = [];
  const failures: DeadlineUpdateFailure[] = [];
  // 分组并发避免大量任务同时发请求；一个失败不阻止其他任务完成。
  for (let offset = 0; offset < taskIds.length; offset += 4) {
    const group = taskIds.slice(offset, offset + 4);
    const results = await Promise.allSettled(group.map(taskId => updateOne(taskId, deadline)));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        if (result.value === 'updated') updatedIds.push(group[index]);
        else skippedCompletedIds.push(group[index]);
      }
      else failures.push({ taskId: group[index], error: result.reason instanceof Error ? result.reason.message : String(result.reason) });
    });
  }
  return { updatedIds, skippedCompletedIds, failures };
}
