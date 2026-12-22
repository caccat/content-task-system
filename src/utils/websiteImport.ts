import type { WebsiteStatus } from '../types';

export interface WebsiteImportRow {
  line: number;
  name: string;
  platform: string;
  price: number | null;
  error: string | null;
}

export interface ExistingWebsiteName {
  id: string;
  name: string;
}

export type WebsiteImportAction = 'add' | 'skip' | 'overwrite';

export interface WebsiteImportPlanRow extends WebsiteImportRow {
  action: WebsiteImportAction;
  expectedExistingId: string | null;
}

export interface WebsiteImportGateway {
  listNames(): Promise<ExistingWebsiteName[]>;
  insert(row: WebsiteImportRow, status: WebsiteStatus, now: string): Promise<void>;
  overwrite(id: string, expectedName: string, row: WebsiteImportRow, status: WebsiteStatus, now: string): Promise<boolean>;
}

export interface WebsiteImportResult {
  createdLines: number[];
  overwrittenLines: number[];
  skippedLines: number[];
  failures: Array<{ line: number; error: string }>;
}

export function websiteNameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

export function matchesWebsiteSearch(name: string, query: string): boolean {
  return websiteNameKey(name).includes(websiteNameKey(query));
}

function splitTsv(text: string): Array<{ line: number; cells: string[]; error: string | null }> {
  const rows: Array<{ line: number; cells: string[]; error: string | null }> = [];
  const cells: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const source = text.replace(/^\uFEFF/, '');
  const finishRow = (error: string | null = null) => {
    cells.push(field);
    if (cells.some(cell => cell.trim())) rows.push({ line: rowLine, cells: [...cells], error });
    cells.length = 0;
    field = '';
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '"') {
      if (quoted && source[index + 1] === '"') { field += '"'; index++; }
      else if (quoted) quoted = false;
      else if (!field) quoted = true;
      else field += char;
    } else if (char === '\t' && !quoted) {
      cells.push(field);
      field = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && source[index + 1] === '\n') index++;
      finishRow();
      line++;
      rowLine = line;
    } else {
      field += char;
      if (char === '\n') line++;
      else if (char === '\r') {
        if (source[index + 1] === '\n') { field += '\n'; index++; }
        line++;
      }
    }
  }
  if (field || cells.length || quoted) finishRow(quoted ? '引号未闭合' : null);
  return rows;
}

function parsePrice(raw: string): number | null {
  const value = raw.trim().replace(/^[¥￥]\s*/, '').replace(/\s*元$/, '').trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) return null;
  const price = Number(value.replace(/,/g, ''));
  return Number.isFinite(price) ? price : null;
}

export function parseWebsiteImport(text: string): WebsiteImportRow[] {
  const rows = splitTsv(text);
  const header = rows[0]?.cells.map(cell => cell.trim().replace(/\s|（元）|\(元\)/g, ''));
  const dataRows = header?.[0] === '网站名称' && header[1] === '投稿平台' && ['发布单价', '单价'].includes(header[2])
    ? rows.slice(1) : rows;
  const seen = new Map<string, number>();
  return dataRows.map(row => {
    const [name = '', platform = '', rawPrice = ''] = row.cells.map(cell => cell.trim());
    const price = parsePrice(rawPrice);
    const key = websiteNameKey(name);
    let error = row.error;
    if (!error && row.cells.length !== 3) error = '需要恰好三列：网站名称、投稿平台、发布单价';
    if (!error && !name) error = '网站名称不能为空';
    if (!error && !platform) error = '投稿平台不能为空';
    if (!error && price === null) error = '发布单价须为不小于 0 的数字，最多两位小数';
    if (!error && seen.has(key)) error = `与粘贴内容第 ${seen.get(key)} 行同名，请删除或修改重复行`;
    if (!error) seen.set(key, row.line);
    return { line: row.line, name, platform, price, error };
  });
}

export function findExistingWebsite(name: string, existing: ExistingWebsiteName[]): ExistingWebsiteName[] {
  const key = websiteNameKey(name);
  return existing.filter(site => websiteNameKey(site.name) === key);
}

export async function runWebsiteImport(
  rows: WebsiteImportPlanRow[],
  status: WebsiteStatus,
  gateway: WebsiteImportGateway,
): Promise<WebsiteImportResult> {
  const existing = await gateway.listNames();
  const result: WebsiteImportResult = { createdLines: [], overwrittenLines: [], skippedLines: [], failures: [] };
  const now = new Date().toISOString();
  for (let offset = 0; offset < rows.length; offset += 4) {
    const batch = rows.slice(offset, offset + 4);
    const outcomes = await Promise.allSettled(batch.map(async row => {
      if (row.error || row.price === null) throw new Error(row.error || '发布单价无效');
      if (row.action === 'skip') return 'skipped' as const;
      const matches = findExistingWebsite(row.name, existing);
      if (matches.length > 1) throw new Error('数据库中有多个同名网站，请先处理后重试');
      if (row.action === 'add') {
        if (matches.length) throw new Error('网站已由其他人创建，请刷新预览并选择跳过或覆盖');
        await gateway.insert(row, status, now);
        return 'created' as const;
      }
      if (matches.length !== 1 || matches[0].id !== row.expectedExistingId) {
        throw new Error('同名网站已变化，请刷新预览后重试');
      }
      const updated = await gateway.overwrite(matches[0].id, matches[0].name, row, status, now);
      if (!updated) throw new Error('网站在保存前发生变化，本次未覆盖；请刷新后重试');
      return 'overwritten' as const;
    }));
    outcomes.forEach((outcome, index) => {
      const line = batch[index].line;
      if (outcome.status === 'rejected') {
        result.failures.push({ line, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
      } else if (outcome.value === 'created') result.createdLines.push(line);
      else if (outcome.value === 'overwritten') result.overwrittenLines.push(line);
      else result.skippedLines.push(line);
    });
  }
  return result;
}
