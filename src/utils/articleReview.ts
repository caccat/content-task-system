export type ReviewKind = 'feedback' | 'edit' | 'ready';
export type ReviewState = 'pending' | 'completed' | 'failed';

export interface ReviewEvent {
  id: string;
  articleId: string;
  kind: ReviewKind;
  state: ReviewState;
  createdAt: string;
  comment: string;
  beforeContent: string;
  afterContent: string;
  contentHash: string;
  articleUpdatedAt: string;
  error: string | null;
}

export interface ReviewRecord {
  articleId: string;
  events: ReviewEvent[];
}

function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }

export interface ReviewOperationPort {
  append: (event: ReviewEvent) => Promise<void>;
  updateArticle: () => Promise<string>;
  finish: (event: ReviewEvent, state: ReviewState, articleUpdatedAt: string, error: string | null) => Promise<void>;
}

export async function runReviewOperation(event: ReviewEvent, port: ReviewOperationPort) {
  await port.append(event); // 更新文章前保留前后快照，失败也能看到此次审核尝试
  let articleUpdatedAt = event.articleUpdatedAt;
  try {
    articleUpdatedAt = await port.updateArticle();
  } catch (error) {
    try { await port.finish(event, 'failed', articleUpdatedAt, errorText(error)); }
    catch (recordError) { throw new Error(`${errorText(error)}；且审核错误状态保存失败：${errorText(recordError)}`); }
    throw error;
  }
  try { await port.finish(event, 'completed', articleUpdatedAt, null); }
  catch (error) { throw new Error(`文章已保存，但审核记录仍待确认：${errorText(error)}。请刷新审核记录核对，勿重复操作`); }
}

export const ARTICLE_REVIEW_PREFIX = 'article_review_';

export function reviewKey(articleId: string) {
  return `${ARTICLE_REVIEW_PREFIX}${articleId}`;
}

export async function hashArticleContent(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function latestReview(record: ReviewRecord | null | undefined): ReviewEvent | null {
  return record?.events.at(-1) || null;
}

export function reviewLabel(event: ReviewEvent | null, contentChanged: boolean): string {
  if (!event) return '待审核';
  if (event.state === 'pending') return '审核记录待确认';
  if (event.state === 'failed') return '审核操作失败';
  if (contentChanged) return '内容再次修改 · 待复审';
  if (event.kind === 'feedback') return '已提修改意见 · 待修改';
  if (event.kind === 'edit') return '审核已修改';
  return '已准备发布';
}

function decodeEntities(value: string) {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (match, code: string) => { const value = Number(code); return value <= 0x10ffff ? String.fromCodePoint(value) : match; })
    .replace(/&#x([\da-f]+);/gi, (match, code: string) => { const value = parseInt(code, 16); return value <= 0x10ffff ? String.fromCodePoint(value) : match; });
}

export function articleTextBlocks(content: string): string[] {
  return decodeEntities(content
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote|section|article)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
  ).split(/\n+/).map(block => block.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export interface ReviewDifference {
  beforeStart: number;
  afterStart: number;
  before: string[];
  after: string[];
}

// 按段落找出改动区域；文章特别长时只比较公共前后缀，避免二次方内存增长。
export function articleDifferences(beforeHtml: string, afterHtml: string): ReviewDifference[] {
  const before = articleTextBlocks(beforeHtml);
  const after = articleTextBlocks(afterHtml);
  const maxBlocks = 200;
  if (before.length > maxBlocks || after.length > maxBlocks) {
    let prefix = 0;
    while (prefix < Math.min(before.length, after.length) && before[prefix] === after[prefix]) prefix++;
    let suffix = 0;
    while (suffix < Math.min(before.length, after.length) - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
    return prefix === before.length && prefix === after.length ? [] : [{
      beforeStart: prefix + 1, afterStart: prefix + 1,
      before: before.slice(prefix, before.length - suffix), after: after.slice(prefix, after.length - suffix),
    }];
  }

  const dp = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      dp[i][j] = before[i] === after[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const changes: ReviewDifference[] = [];
  let i = 0;
  let j = 0;
  let current: ReviewDifference | null = null;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      if (current) { changes.push(current); current = null; }
      i++; j++;
    } else {
      if (!current) current = { beforeStart: i + 1, afterStart: j + 1, before: [], after: [] };
      if (j === after.length || (i < before.length && dp[i + 1][j] >= dp[i][j + 1])) current.before.push(before[i++]);
      else current.after.push(after[j++]);
    }
  }
  if (current) changes.push(current);
  return changes;
}
