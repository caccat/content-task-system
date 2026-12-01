import { useEffect, useState } from 'react';
import { Alert, Card, Collapse, Empty, Space, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { loadReviewRecord } from '../services/articleReview';
import { articleDifferences, articleTextBlocks, type ReviewEvent } from '../utils/articleReview';

const { Text } = Typography;

function ReviewDifferenceView({ event }: { event: ReviewEvent }) {
  if (event.kind !== 'edit') return null;
  const differences = articleDifferences(event.beforeContent, event.afterContent);
  return <Space direction="vertical" style={{ width: '100%' }} size="middle">
    {differences.length ? differences.map((change, index) => <div key={index} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Card size="small" title={`修改前 · 第 ${change.beforeStart} 段`} style={{ background: '#fff1f0' }}>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{change.before.length ? change.before.join('\n') : '（此处原本没有内容）'}</pre>
      </Card>
      <Card size="small" title={`修改后 · 第 ${change.afterStart} 段`} style={{ background: '#f6ffed' }}>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{change.after.length ? change.after.join('\n') : '（此处内容已删除）'}</pre>
      </Card>
    </div>) : <>
      <Alert type="info" title="正文文字相同，修改了格式或 HTML 结构" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <Card size="small" title="修改前 HTML"><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{event.beforeContent}</pre></Card>
        <Card size="small" title="修改后 HTML"><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{event.afterContent}</pre></Card>
      </div>
    </>}
    <Collapse size="small" items={[{ key: 'full', label: '查看修改前与修改后的完整内容', children: <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Card size="small" title="修改前"><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 360, overflowY: 'auto' }}>{articleTextBlocks(event.beforeContent).join('\n\n') || event.beforeContent}</pre></Card>
      <Card size="small" title="修改后"><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 360, overflowY: 'auto' }}>{articleTextBlocks(event.afterContent).join('\n\n') || event.afterContent}</pre></Card>
    </div> }]}/>
  </Space>;
}

export default function ReviewHistory({ articleId, refreshKey = 0 }: { articleId: string; refreshKey?: number }) {
  const [events, setEvents] = useState<ReviewEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const record = await loadReviewRecord(articleId);
        if (active) { setEvents(record.events); setError(null); }
      } catch (cause) {
        if (active) setError(`审核记录读取失败：${cause instanceof Error ? cause.message : String(cause)}`);
      } finally { if (active) setLoading(false); }
    };
    void load();
    return () => { active = false; };
  }, [articleId, refreshKey]);

  return <div style={{ marginTop: 20 }}>
    <Space style={{ marginBottom: 8 }}><Text strong>审核记录</Text><Tag>{events.length} 条</Tag></Space>
    {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}
    {!loading && !error && !events.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无审核记录" />}
    <Collapse key={events.at(-1)?.id || 'empty'} defaultActiveKey={events.at(-1)?.id ? [events.at(-1)!.id] : []} items={[...events].reverse().map(event => ({
      key: event.id,
      label: <Space wrap><Tag color={event.kind === 'feedback' ? 'orange' : event.kind === 'edit' ? 'blue' : 'green'}>{event.kind === 'feedback' ? '修改意见' : event.kind === 'edit' ? '直接修改' : '准备发布'}</Tag><Text>{dayjs(event.createdAt).format('YYYY-MM-DD HH:mm:ss')}</Text>{event.state !== 'completed' && <Tag color="red">{event.state === 'failed' ? '操作失败' : '待确认'}</Tag>}</Space>,
      children: <Space direction="vertical" style={{ width: '100%' }} size="middle">
        {event.comment && <Alert type="warning" title="审核意见" description={event.comment} />}
        {event.error && <Alert type="error" title="此次审核操作失败，修改未应用到文章" description={event.error} />}
        {event.state === 'pending' && <Alert type="warning" title="审核记录待确认" description="文章可能已经更新；请核对当前正文和记录，勿重复提交。" />}
        <ReviewDifferenceView event={event} />
        {event.kind === 'feedback' && <Text type="secondary">此意见提出时的文章内容已作为审核基准保存；内容生成者再次修改后，审核列表会提示待复审。</Text>}
      </Space>,
    }))} />
  </div>;
}
