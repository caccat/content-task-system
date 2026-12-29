export interface CreatedTaskSearchFields {
  websiteName: string;
  city: string;
  note: string;
}

interface SearchTask {
  city: string;
  writing_suggestions?: string | null;
}

interface SearchArticle {
  task_id?: string | null;
  website?: string | null;
  notes?: string | null;
}

function includesText(value: string | null | undefined, query: string): boolean {
  return (value || '').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

export function matchesCreatedTaskArticleSearch(
  task: SearchTask,
  article: SearchArticle,
  websiteNames: Map<string, string>,
  search: CreatedTaskSearchFields,
): boolean {
  const websiteId = article.website || '';
  const websiteName = websiteNames.get(websiteId) || websiteId;
  return includesText(websiteName, search.websiteName)
    && includesText(task.city, search.city)
    && includesText(article.notes ?? task.writing_suggestions, search.note);
}

export function visibleCreatedTaskIds(group: { articles: SearchArticle[] }): string[] {
  return [...new Set(group.articles.map(article => article.task_id).filter((id): id is string => Boolean(id)))];
}
