import { supabase } from '../supabase';
import type { BatchCreationGateway, BatchCreationTask } from '../utils/batchCreation';

function detail(error: unknown): string {
  return error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
}

export const batchCreationGateway: BatchCreationGateway = {
  async insertTask(id: string, task: BatchCreationTask) {
    const { data, error } = await supabase.from('tasks').insert({
      id, ...task, generation_mode: 'manual', ai_status: null, user_title: null, extra_requirement: null,
    }).select('id');
    if (error) throw new Error(detail(error));
    if (!data?.length) throw new Error('数据库未确认任务写入');
  },

  async findTask(id: string) {
    const { data, error } = await supabase.from('tasks').select('id').eq('id', id).maybeSingle();
    if (error) throw new Error(detail(error));
    return Boolean(data);
  },

  async insertArticle(id: string, taskId: string, task: BatchCreationTask, index: number) {
    const { data, error } = await supabase.from('articles').insert({
      id, task_id: taskId, content: '', status: 'draft',
      website: task.websites.length ? task.websites[index % task.websites.length] : null,
      notes: task.writing_suggestions || null,
    }).select('id');
    if (error) throw new Error(detail(error));
    if (!data?.length) throw new Error('数据库未确认文章写入');
  },

  async findArticle(id: string) {
    const { data, error } = await supabase.from('articles').select('task_id').eq('id', id).maybeSingle();
    if (error) throw new Error(detail(error));
    return data || null;
  },
};
