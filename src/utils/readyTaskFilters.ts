import { articleProducerId, matchesProducerAssignment } from './batchAssignments.ts';

interface ReadyArticle {
  status: string;
  website?: string | null;
  content_producer_id?: string | null;
}

export interface ReadyTask {
  websites: string[];
  content_producer_id?: string | null;
  articles: ReadyArticle[];
}

export function readyTaskProducerIds(task: ReadyTask): Array<string | null> {
  const readyArticles = task.articles.filter(article => article.status === 'ready');
  if (!readyArticles.length) return [task.content_producer_id ?? null];
  return [...new Set(readyArticles.map(article => articleProducerId(task.content_producer_id, article)))];
}

export function readyTaskWebsiteIds(task: ReadyTask): string[] {
  const readyArticles = task.articles.filter(article => article.status === 'ready');
  if (!readyArticles.length) return task.websites;
  return [...new Set(readyArticles.flatMap(article => article.website ? [article.website] : task.websites))];
}

export function readyTaskFilterOptions<T extends ReadyTask>(tasks: T[]) {
  return {
    producerIds: [...new Set(tasks.flatMap(readyTaskProducerIds))],
    websiteIds: [...new Set(tasks.flatMap(readyTaskWebsiteIds))],
  };
}

export function matchesReadyTaskFilters(task: ReadyTask, producerId?: string, websiteId?: string): boolean {
  const readyArticles = task.articles.filter(article => article.status === 'ready');
  if (!readyArticles.length) {
    // 仅用于旧 AI 已完成但文章列表为空的兜底任务；刷新后仍会重新取文章。
    return matchesProducerAssignment(task.content_producer_id, producerId)
      && (!websiteId || task.websites.includes(websiteId));
  }
  // 两个条件必须命中同一篇待发布文章，避免任务内不同文章交叉匹配。
  return readyArticles.some(article =>
    matchesProducerAssignment(articleProducerId(task.content_producer_id, article), producerId)
    && (!websiteId || (article.website ? article.website === websiteId : task.websites.includes(websiteId))));
}
