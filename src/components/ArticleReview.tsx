import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, DatePicker, Input, message, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { CheckCircleOutlined, EditOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { supabase } from '../supabase';
import { useWebsites } from '../hooks/useWebsites';
import { invalidateTasksCache } from '../hooks/useSupabase';
import { loadReviewArticle, loadReviewRecords, markReviewReady, saveReviewEdit, submitReviewFeedback, type ReviewableArticle } from '../services/articleReview';
import { articleTextBlocks, hashArticleContent, latestReview, reviewLabel, type ReviewRecord } from '../utils/articleReview';
import RichTextEditor from './RichTextEditor';
import ReviewHistory from './ReviewHistory';
import { useContentProducers } from '../hooks/useContentProducers';
import { articleProducerId, matchesProducerAssignment, UNASSIGNED_PRODUCER } from '../utils/batchAssignments';

const { Title, Text } = Typography;
const { TextArea } = Input;

interface ReviewTask {
  id: string;
  city: string;
  deadline: string;
  generation_mode: string;
  content_producer_id?: string | null;
}

interface ReviewItem {
  id: string;
  task_id: string;
  content_producer_id?: string | null;
  status: 'draft' | 'ready';
  website: string | null;
  content_head: string;
  updated_at: string;
  task: ReviewTask;
  review: ReviewRecord | null;
  contentChanged: boolean;
}

function detail(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

export default function ArticleReview({ onStatusChange }: { onStatusChange?: () => void }) {
  const [selectedDate, setSelectedDate] = useState<Dayjs | null>(dayjs());
  const [filterProducer, setFilterProducer] = useState<string | undefined>();
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<ReviewableArticle | null>(null);
  const [editedContent, setEditedContent] = useState('');
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const loadVersion = useRef(0);
  const { websites, error: websiteError } = useWebsites();
  const { producers, error: producersError } = useContentProducers();

  const loadItems = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    try {
      const tasks: ReviewTask[] = [];
      for (let offset = 0; ; offset += 1000) {
        let query = supabase.from('tasks').select('*').order('created_at', { ascending: false }).range(offset, offset + 999);
        if (selectedDate) query = query.eq('deadline', selectedDate.format('YYYY-MM-DD'));
        const { data, error: taskError } = await query;
        if (taskError) throw new Error(`读取任务失败：${detail(taskError)}`);
        tasks.push(...(data || []));
        if ((data || []).length < 1000) break;
      }
      const taskById = new Map(tasks.map(task => [task.id, task]));
      const articleRows: Array<Omit<ReviewItem, 'task' | 'review' | 'contentChanged'>> = [];
      for (let offset = 0; offset < tasks.length; offset += 20) {
        const taskIds = tasks.slice(offset, offset + 20).map(task => task.id);
        for (let page = 0; ; page += 1000) {
          const { data, error: articleError } = await supabase.from('articles')
            .select('id,task_id,status,website,content_head,content_producer_id,updated_at')
            .in('task_id', taskIds).in('status', ['draft', 'ready']).eq('has_content', true)
            .order('created_at', { ascending: false }).range(page, page + 999);
          if (articleError) throw new Error(`读取待审核文章失败：${detail(articleError)}`);
          articleRows.push(...((data || []) as typeof articleRows));
          if ((data || []).length < 1000) break;
        }
      }
      const records = await loadReviewRecords(articleRows.map(article => article.id));
      const changed = new Set<string>();
      const possiblyChanged = articleRows.filter(article => {
        const event = latestReview(records.get(article.id));
        return event?.state === 'completed' && event.articleUpdatedAt !== article.updated_at;
      });
      for (let offset = 0; offset < possiblyChanged.length; offset += 20) {
        const ids = possiblyChanged.slice(offset, offset + 20).map(article => article.id);
        const { data, error: contentError } = await supabase.from('articles').select('id,content').in('id', ids);
        if (contentError) throw new Error(`核对文章复审状态失败：${detail(contentError)}`);
        if ((data || []).length !== ids.length) throw new Error('核对文章复审状态失败：部分文章已不存在，请刷新');
        for (const article of data || []) {
          const event = latestReview(records.get(article.id));
          if (event && event.contentHash !== await hashArticleContent(article.content || '')) changed.add(article.id);
        }
      }
      const next = articleRows.map(article => ({
        ...article, task: taskById.get(article.task_id)!, review: records.get(article.id) || null, contentChanged: changed.has(article.id),
      })).filter(article => Boolean(article.task));
      next.sort((a, b) => Number(b.contentChanged) - Number(a.contentChanged) || b.updated_at.localeCompare(a.updated_at));
      if (loadVersion.current === version) { setItems(next); setError(null); }
    } catch (cause) {
      if (loadVersion.current === version) setError(detail(cause));
    } finally { if (loadVersion.current === version) setLoading(false); }
  }, [selectedDate]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadItems(), 0);
    return () => window.clearTimeout(timer);
  }, [loadItems]);

  const filteredItems = useMemo(() => items.filter(item => matchesProducerAssignment(articleProducerId(item.task.content_producer_id, item), filterProducer)), [items, filterProducer]);

  const openArticle = async (id: string) => {
    try {
      const article = await loadReviewArticle(id);
      if (article.status === 'published' || !article.content.trim()) throw new Error('文章已发布或没有正文，请刷新审核列表');
      setSelectedArticle(article);
      setEditedContent(article.content);
      setComment('');
      setHistoryVersion(version => version + 1);
    } catch (cause) { message.error(detail(cause)); }
  };

  const afterAction = async (id: string, successText: string) => {
    invalidateTasksCache();
    onStatusChange?.();
    const article = await loadReviewArticle(id);
    setSelectedArticle(article);
    setEditedContent(article.content);
    setComment('');
    setHistoryVersion(version => version + 1);
    await loadItems();
    message.success(successText);
  };

  const saveEdit = async () => {
    if (!selectedArticle) return;
    setSaving(true);
    try {
      await saveReviewEdit(selectedArticle, editedContent, comment);
      await afterAction(selectedArticle.id, '文章与修改详情已保存；文章仍为草稿，可继续审核或准备发布');
    } catch (cause) { message.error(detail(cause)); setHistoryVersion(version => version + 1); void loadItems(); }
    finally { setSaving(false); }
  };

  const sendFeedback = async () => {
    if (!selectedArticle) return;
    if (editedContent !== selectedArticle.content) { message.warning('编辑框中有尚未保存的修改；请先保存文章或恢复原文'); return; }
    setSaving(true);
    try {
      await submitReviewFeedback(selectedArticle, comment);
      await afterAction(selectedArticle.id, '修改意见已保存；文章留在审核列表，内容生成者可查看');
    } catch (cause) { message.error(detail(cause)); setHistoryVersion(version => version + 1); void loadItems(); }
    finally { setSaving(false); }
  };

  const preparePublish = async () => {
    if (!selectedArticle) return;
    if (editedContent !== selectedArticle.content || comment.trim()) { message.warning('请先保存文章修改或提交意见，再准备发布'); return; }
    setSaving(true);
    try {
      await markReviewReady(selectedArticle);
      await afterAction(selectedArticle.id, '已标记为准备发布，文章进入现有【待发布】流程');
    } catch (cause) { message.error(detail(cause)); setHistoryVersion(version => version + 1); void loadItems(); }
    finally { setSaving(false); }
  };

  const columns = useMemo(() => [
    { title: '文章标题', dataIndex: 'content_head', width: 300, render: (value: string) => <Text ellipsis={{ tooltip: articleTextBlocks(value)[0] || '未识别标题' }} style={{ maxWidth: 280 }}>{articleTextBlocks(value)[0] || '未识别标题'}</Text> },
    { title: '地区', dataIndex: ['task', 'city'], width: 110 },
    { title: '生成者', width: 120, render: (_: unknown, row: ReviewItem) => producers.find(person => person.id === articleProducerId(row.task.content_producer_id, row))?.name || '未分配' },
    { title: '文章完成日期', dataIndex: ['task', 'deadline'], width: 135 },
    { title: '发布网站', dataIndex: 'website', width: 160, render: (value: string | null) => websites.find(site => site.id === value)?.name || value || '未设置' },
    { title: '文章状态', dataIndex: 'status', width: 110, render: (value: string) => <Tag color={value === 'ready' ? 'blue' : 'default'}>{value === 'ready' ? '准备发布' : '草稿'}</Tag> },
    { title: '审核状态', width: 220, render: (_: unknown, row: ReviewItem) => <Tag color={row.contentChanged ? 'orange' : latestReview(row.review)?.kind === 'feedback' ? 'gold' : 'blue'}>{reviewLabel(latestReview(row.review), row.contentChanged)}</Tag> },
    { title: '最近修改', dataIndex: 'updated_at', width: 170, render: (value: string) => dayjs(value).format('YYYY-MM-DD HH:mm') },
    { title: '操作', width: 100, fixed: 'right' as const, render: (_: unknown, row: ReviewItem) => <Button size="small" icon={<EditOutlined />} onClick={() => void openArticle(row.id)}>审核</Button> },
  ], [websites, producers]);

  return <Space direction="vertical" style={{ width: '100%' }} size="middle">
    <Card>
      <Title level={3}>文章审核</Title>
      <Text type="secondary">这里显示有正文且尚未发布的文章。提交修改意见后，文章仍在审核列表；内容生成者再次修改正文时会标为“待复审”。准备发布沿用现有流程。</Text>
      <div style={{ marginTop: 16 }}><Space wrap>
        <DatePicker value={selectedDate} onChange={setSelectedDate} allowClear placeholder="全部日期" />
        <Select placeholder="筛选生成者" value={filterProducer} onChange={setFilterProducer} allowClear showSearch optionFilterProp="label" style={{ width: 180 }} options={[...producers.map(person => ({ value: person.id, label: `${person.name}${person.is_active ? '' : '（已停用）'}` })), { value: UNASSIGNED_PRODUCER, label: '未分配' }]} />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void loadItems()}>刷新审核列表</Button>
        <Text>共 {filteredItems.length} 篇文章</Text>
      </Space></div>
      {error && <Alert type="error" showIcon title={error} style={{ marginTop: 12 }} />}
      {websiteError && <Alert type="error" showIcon title={`读取网站名称失败：${websiteError}`} style={{ marginTop: 12 }} />}
      {producersError && <Alert type="error" showIcon title={producersError} style={{ marginTop: 12 }} />}
    </Card>
    <Card><Table<ReviewItem> rowKey="id" dataSource={filteredItems} loading={loading} columns={columns} pagination={{ pageSize: 20 }} scroll={{ x: 1400 }} locale={{ emptyText: '当前筛选没有可审核的文章；清空日期或生成者可查看全部' }} /></Card>
    <Modal title="审核文章" open={!!selectedArticle} onCancel={() => { if (!saving) setSelectedArticle(null); }} footer={null} width={1000} destroyOnHidden>
      {selectedArticle && <Space direction="vertical" style={{ width: '100%' }} size="middle">
        <Space><Tag color={selectedArticle.status === 'ready' ? 'blue' : 'default'}>{selectedArticle.status === 'ready' ? '准备发布' : '草稿'}</Tag><Text type="secondary">文章 ID：{selectedArticle.id}</Text></Space>
        <RichTextEditor value={editedContent} onChange={setEditedContent} placeholder="在这里修改文章内容" />
        <TextArea rows={3} value={comment} onChange={event => setComment(event.target.value)} placeholder="可填写修改原因；如果不修改正文，在这里写修改意见" />
        <Space wrap>
          <Button type="primary" loading={saving} disabled={editedContent === selectedArticle.content} onClick={() => void saveEdit()}>保存文章与修改详情</Button>
          <Button loading={saving} disabled={!comment.trim()} onClick={() => void sendFeedback()}>只提交修改意见</Button>
          <Button type="primary" icon={<CheckCircleOutlined />} loading={saving} disabled={selectedArticle.status === 'ready'} onClick={() => void preparePublish()}>准备发布</Button>
        </Space>
        <ReviewHistory articleId={selectedArticle.id} refreshKey={historyVersion} />
      </Space>}
    </Modal>
  </Space>;
}
