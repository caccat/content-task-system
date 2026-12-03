import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../supabase';
import type { ContentProducer } from '../types';

let cache: { data: ContentProducer[]; at: number } | null = null;
const CACHE_MS = 30_000;

export function useContentProducers(enabled = true) {
  const [producers, setProducers] = useState<ContentProducer[]>(() => cache?.data || []);
  const [loading, setLoading] = useState(() => !cache);
  const [error, setError] = useState<string | null>(null);

  const refreshProducers = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error: queryError } = await supabase.from('content_producers')
        .select('id,name,is_active,created_at,updated_at').order('created_at', { ascending: true });
      if (queryError) throw new Error(queryError.message);
      const next = (data || []) as ContentProducer[];
      cache = { data: next, at: Date.now() };
      setProducers(next);
      setError(null);
      return next;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setError(`读取生成者失败：${detail}`);
      throw cause;
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const initial = !cache || Date.now() - cache.at > CACHE_MS
      ? window.setTimeout(() => void refreshProducers().catch(() => {}), 0)
      : null;
    const timer = window.setInterval(() => void refreshProducers().catch(() => {}), 60_000);
    return () => { if (initial !== null) window.clearTimeout(initial); window.clearInterval(timer); };
  }, [enabled, refreshProducers]);

  const saveProducer = async (name: string, id?: string) => {
    const cleanName = name.trim();
    if (!cleanName) throw new Error('请输入生成者姓名');
    const result = id
      ? await supabase.from('content_producers').update({ name: cleanName, updated_at: new Date().toISOString() }).eq('id', id).select('id')
      : await supabase.from('content_producers').insert({ name: cleanName }).select('id');
    if (result.error) throw new Error(`保存生成者失败：${result.error.message}`);
    if (!result.data?.length) throw new Error('保存生成者失败：记录不存在或没有写入权限');
    cache = null;
    try { await refreshProducers(); }
    catch (cause) { throw new Error(`生成者已保存，但刷新名单失败：${cause instanceof Error ? cause.message : String(cause)}`); }
  };

  const setProducerActive = async (id: string, isActive: boolean) => {
    const { data, error: updateError } = await supabase.from('content_producers')
      .update({ is_active: isActive, updated_at: new Date().toISOString() }).eq('id', id).select('id');
    if (updateError) throw new Error(`修改生成者状态失败：${updateError.message}`);
    if (!data?.length) throw new Error('修改生成者状态失败：记录不存在或没有写入权限');
    cache = null;
    try { await refreshProducers(); }
    catch (cause) { throw new Error(`生成者状态已修改，但刷新名单失败：${cause instanceof Error ? cause.message : String(cause)}`); }
  };

  return { producers, loading, error, refreshProducers, saveProducer, setProducerActive };
}
