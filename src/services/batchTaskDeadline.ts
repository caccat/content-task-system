import dayjs from 'dayjs';
import { supabase } from '../supabase';
import { invalidateTasksCache } from '../hooks/useSupabase';
import { isFullyPublishedTask } from '../utils/batchTaskDeadline';

function detail(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

export async function updateTaskDeadlineIfIncomplete(taskId: string, expectedDeadline: string, nextDeadline: string): Promise<'updated' | 'skipped_completed'> {
  const { data: task, error: taskError } = await supabase.from('tasks').select('id,quantity,deadline').eq('id', taskId).single();
  if (taskError) throw new Error(`读取任务失败：${detail(taskError)}`);
  if (!task) throw new Error('任务已不存在，请刷新列表');
  if (dayjs(task.deadline).format('YYYY-MM-DD') !== expectedDeadline) throw new Error('任务截止日期已被其他人修改，请刷新列表后重试');

  const { data: articles, error: articleError } = await supabase.from('articles').select('status').eq('task_id', taskId);
  if (articleError) throw new Error(`读取文章状态失败：${detail(articleError)}`);
  if (!articles?.length) throw new Error('任务文章已变更，请刷新列表后重试');
  if (isFullyPublishedTask({ id: taskId, quantity: task.quantity, articles })) return 'skipped_completed';

  const { data, error } = await supabase.from('tasks')
    .update({ deadline: nextDeadline, updated_at: new Date().toISOString() })
    .eq('id', taskId).eq('deadline', task.deadline).select('id');
  if (error) throw new Error(`修改截止日期失败：${detail(error)}`);
  if (!data?.length) throw new Error('任务已在另一窗口修改，本次更新未执行；请刷新后重试');
  invalidateTasksCache();
  return 'updated';
}
