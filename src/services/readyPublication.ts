import { supabase } from '../supabase';
import { invalidateTasksCache } from '../hooks/useSupabase';
import { assertReadyPublicationResult } from '../utils/readyPublication';

export async function markReadyArticlePublished(taskId: string, articleId: string): Promise<void> {
  const now = new Date().toISOString();
  const result = await supabase.from('articles')
    .update({ status: 'published', published_at: now, published_by: '', updated_at: now })
    .eq('id', articleId).eq('task_id', taskId).eq('status', 'ready')
    .select('id');
  assertReadyPublicationResult(result);
  invalidateTasksCache();
}
