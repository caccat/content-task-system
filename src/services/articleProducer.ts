import { supabase } from '../supabase';
import { invalidateTasksCache } from '../hooks/useSupabase';

function detail(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

export async function requireActiveProducer(producerId: string) {
  const { data, error } = await supabase.from('content_producers')
    .select('id,is_active').eq('id', producerId).single();
  if (error) throw new Error(`核对生成者失败：${detail(error)}`);
  if (!data?.is_active) throw new Error('所选生成者已停用或不存在，请刷新名单后重试');
}

export async function reassignBlankDraftArticle(articleId: string, producerId: string, expectedOverrideId: string | null): Promise<'updated' | 'skipped_changed'> {
  // 数据库条件在写入时重新核对；已填写正文、已准备发布或已发布的文章本次跳过。
  let query = supabase.from('articles')
    .update({ content_producer_id: producerId, updated_at: new Date().toISOString() })
    .eq('id', articleId).eq('status', 'draft').eq('has_content', false);
  // 另一个窗口若先修改了归属，不覆盖它；由用户刷新后再决定。
  query = expectedOverrideId === null
    ? query.is('content_producer_id', null)
    : query.eq('content_producer_id', expectedOverrideId);
  const { data, error } = await query.select('id');
  if (error) throw new Error(`修改文章生成者失败：${detail(error)}`);
  if (!data?.length) return 'skipped_changed';
  invalidateTasksCache();
  return 'updated';
}
