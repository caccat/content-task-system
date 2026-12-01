import { supabase } from '../supabase';
import { hashArticleContent, reviewKey, runReviewOperation, type ReviewEvent, type ReviewRecord } from '../utils/articleReview';

export interface ReviewableArticle {
  id: string;
  task_id: string;
  content: string;
  status: 'draft' | 'ready' | 'published';
  updated_at: string;
}

type StoredRecord = { value: string; updated_at: string };
function detail(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

function parseRecord(articleId: string, value: string): ReviewRecord {
  let record: ReviewRecord;
  try { record = JSON.parse(value) as ReviewRecord; }
  catch { throw new Error(`文章 ${articleId} 的审核记录格式损坏`); }
  if (record.articleId !== articleId || !Array.isArray(record.events)) throw new Error(`文章 ${articleId} 的审核记录格式损坏`);
  return record;
}

async function loadStoredRecord(articleId: string): Promise<{ record: ReviewRecord; row: StoredRecord | null }> {
  const { data, error } = await supabase.from('settings').select('value,updated_at').eq('key', reviewKey(articleId)).maybeSingle();
  if (error) throw new Error(`读取审核记录失败：${detail(error)}`);
  return { record: data ? parseRecord(articleId, data.value) : { articleId, events: [] }, row: data };
}

export async function loadReviewRecord(articleId: string): Promise<ReviewRecord> {
  return (await loadStoredRecord(articleId)).record;
}

export async function loadReviewRecords(articleIds: string[]): Promise<Map<string, ReviewRecord>> {
  const records = new Map<string, ReviewRecord>();
  for (let offset = 0; offset < articleIds.length; offset += 40) {
    const ids = articleIds.slice(offset, offset + 40);
    const { data, error } = await supabase.from('settings').select('key,value').in('key', ids.map(reviewKey));
    if (error) throw new Error(`读取审核记录失败：${detail(error)}`);
    for (const row of data || []) {
      const articleId = String(row.key).slice(reviewKey('').length);
      records.set(articleId, parseRecord(articleId, row.value));
    }
  }
  return records;
}

async function changeRecord(articleId: string, change: (record: ReviewRecord) => ReviewRecord) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { record, row } = await loadStoredRecord(articleId);
    const next = change(record);
    if (row) {
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString();
      const { data, error } = await supabase.from('settings')
        .update({ value: JSON.stringify(next), updated_at: updatedAt })
        .eq('key', reviewKey(articleId)).eq('updated_at', row.updated_at).select('updated_at');
      if (error) throw new Error(`保存审核记录失败：${detail(error)}`);
      if (data?.length) return;
    } else {
      const { error } = await supabase.from('settings').insert({ key: reviewKey(articleId), value: JSON.stringify(next) });
      if (!error) return;
      if (error.code !== '23505') throw new Error(`保存审核记录失败：${detail(error)}`);
    }
  }
  throw new Error('审核记录在另一窗口持续变化，本次保存未执行；请刷新后重试');
}

async function appendEvent(event: ReviewEvent) {
  await changeRecord(event.articleId, current => ({ ...current, events: [...current.events, event] }));
}

async function finishEvent(event: ReviewEvent, state: ReviewEvent['state'], articleUpdatedAt: string, error: string | null) {
  await changeRecord(event.articleId, current => {
    if (!current.events.some(item => item.id === event.id)) throw new Error('审核事件已丢失，请刷新后重试');
    return { ...current, events: current.events.map(item => item.id === event.id ? { ...item, state, articleUpdatedAt, error } : item) };
  });
}

export async function loadReviewArticle(articleId: string): Promise<ReviewableArticle> {
  const { data, error } = await supabase.from('articles').select('id,task_id,content,status,updated_at').eq('id', articleId).single();
  if (error) throw new Error(`读取文章失败：${detail(error)}`);
  if (!data) throw new Error('文章已不存在');
  return data as ReviewableArticle;
}

function assertReviewable(article: ReviewableArticle) {
  if (article.status === 'published') throw new Error('文章已发布，不能继续审核');
  if (!article.content?.trim()) throw new Error('文章没有内容，暂不能审核');
}

async function assertCurrent(snapshot: ReviewableArticle) {
  const current = await loadReviewArticle(snapshot.id);
  if (current.updated_at !== snapshot.updated_at || current.content !== snapshot.content || current.status !== snapshot.status) {
    throw new Error('文章已在另一窗口修改，请重新打开后再审核');
  }
  assertReviewable(current);
}

async function updateArticle(snapshot: ReviewableArticle, updates: { content?: string; status?: 'draft' | 'ready' }) {
  const updatedAt = new Date(Math.max(Date.now(), Date.parse(snapshot.updated_at) + 1)).toISOString();
  const { data, error } = await supabase.from('articles')
    .update({ ...updates, updated_at: updatedAt })
    .eq('id', snapshot.id).eq('updated_at', snapshot.updated_at).eq('status', snapshot.status).select('id,updated_at');
  if (error) throw new Error(`保存文章失败：${detail(error)}`);
  if (!data?.length) throw new Error('文章已在另一窗口修改，本次保存未执行；请重新打开后重试');
  return data[0].updated_at as string;
}

async function createEvent(snapshot: ReviewableArticle, kind: ReviewEvent['kind'], afterContent: string, comment: string, state: ReviewEvent['state']): Promise<ReviewEvent> {
  return {
    id: crypto.randomUUID(), articleId: snapshot.id, kind, state, createdAt: new Date().toISOString(),
    comment: comment.trim(), beforeContent: snapshot.content, afterContent,
    contentHash: await hashArticleContent(afterContent), articleUpdatedAt: snapshot.updated_at, error: null,
  };
}

async function applyWithRecord(snapshot: ReviewableArticle, event: ReviewEvent, updates: { content?: string; status?: 'draft' | 'ready' }) {
  await runReviewOperation(event, {
    append: appendEvent,
    updateArticle: () => updateArticle(snapshot, updates),
    finish: finishEvent,
  });
}

export async function saveReviewEdit(snapshot: ReviewableArticle, afterContent: string, comment = '') {
  await assertCurrent(snapshot);
  if (!afterContent.trim()) throw new Error('文章内容不能为空');
  if (afterContent === snapshot.content) {
    if (comment.trim()) return submitReviewFeedback(snapshot, comment);
    throw new Error('文章内容没有变化，也没有填写修改意见');
  }
  const event = await createEvent(snapshot, 'edit', afterContent, comment, 'pending');
  await applyWithRecord(snapshot, event, { content: afterContent, status: 'draft' });
}

export async function submitReviewFeedback(snapshot: ReviewableArticle, comment: string) {
  await assertCurrent(snapshot);
  if (!comment.trim()) throw new Error('请填写修改意见');
  const event = await createEvent(snapshot, 'feedback', snapshot.content, comment, snapshot.status === 'ready' ? 'pending' : 'completed');
  if (snapshot.status === 'ready') await applyWithRecord(snapshot, event, { status: 'draft' });
  else await appendEvent(event); // 草稿仅追加意见，保留原内容和状态
}

export async function markReviewReady(snapshot: ReviewableArticle) {
  await assertCurrent(snapshot);
  if (snapshot.status === 'ready') throw new Error('文章已处于准备发布状态');
  const event = await createEvent(snapshot, 'ready', snapshot.content, '', 'pending');
  await applyWithRecord(snapshot, event, { status: 'ready' });
}
