import { supabase } from '../supabase';
import type { WebsiteStatus } from '../types';
import type { WebsiteImportGateway, WebsiteImportRow, ExistingWebsiteName } from '../utils/websiteImport';

function detail(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

export const websiteImportGateway: WebsiteImportGateway = {
  async listNames(): Promise<ExistingWebsiteName[]> {
    const names: ExistingWebsiteName[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase.from('websites')
        .select('id,name').order('created_at', { ascending: false }).order('id').range(offset, offset + 999);
      if (error) throw new Error(`读取现有网站失败：${detail(error)}`);
      names.push(...(data || []));
      if ((data || []).length < 1000) return names;
    }
  },

  async insert(row: WebsiteImportRow, status: WebsiteStatus, now: string): Promise<void> {
    const { data, error } = await supabase.from('websites')
      .insert({
        name: row.name, platform: row.platform, price: row.price, status,
        created_at: now, updated_at: now, status_updated_at: now,
      }).select('id');
    if (error) throw new Error(`创建网站失败：${detail(error)}`);
    if (!data?.length) throw new Error('创建网站后未收到确认，请刷新列表核对，避免重复导入');
  },

  async overwrite(id: string, expectedName: string, row: WebsiteImportRow, status: WebsiteStatus, now: string): Promise<boolean> {
    // 保留原 ID 和媒体绑定，现有任务仍引用该网站；创建时间按本次覆盖重置。
    const { data, error } = await supabase.from('websites')
      .update({
        name: row.name, platform: row.platform, price: row.price, status,
        created_at: now, updated_at: now, status_updated_at: now,
      })
      .eq('id', id).eq('name', expectedName).select('id');
    if (error) throw new Error(`覆盖网站失败：${detail(error)}`);
    return Boolean(data?.length);
  },
};
