import { useState } from 'react';
import { Alert, Button, Card, Input, Modal, Space, Table, Tag, Typography, message } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useContentProducers } from '../hooks/useContentProducers';
import type { ContentProducer } from '../types';

const { Title, Text } = Typography;

export default function ContentProducerManager() {
  const { producers, loading, error, refreshProducers, saveProducer, setProducerActive } = useContentProducers();
  const [editing, setEditing] = useState<ContentProducer | null | 'new'>(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const open = (producer: ContentProducer | 'new') => {
    setEditing(producer);
    setName(producer === 'new' ? '' : producer.name);
  };

  const save = async () => {
    setSaving(true);
    try {
      await saveProducer(name, editing && editing !== 'new' ? editing.id : undefined);
      setEditing(null);
      message.success('生成者已保存');
    } catch (cause) { message.error(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  };

  const toggle = async (producer: ContentProducer) => {
    try {
      await setProducerActive(producer.id, !producer.is_active);
      message.success(producer.is_active ? '已停用；历史任务仍保留该生成者' : '已启用');
    } catch (cause) { message.error(cause instanceof Error ? cause.message : String(cause)); }
  };

  return <Card>
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Space wrap><Title level={3} style={{ margin: 0 }}>生成者管理</Title><Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>新增生成者</Button><Button icon={<ReloadOutlined />} loading={loading} onClick={() => void refreshProducers().catch(() => {})}>刷新</Button></Space>
      <Text type="secondary">停用后不能再分配新任务，已有任务和筛选仍保留该人员。</Text>
      {error && <Alert type="error" showIcon title={error} />}
      <Table<ContentProducer> rowKey="id" dataSource={producers} loading={loading} pagination={false} columns={[
        { title: '姓名', dataIndex: 'name' },
        { title: '状态', dataIndex: 'is_active', render: (active: boolean) => <Tag color={active ? 'green' : 'default'}>{active ? '启用' : '停用'}</Tag> },
        { title: '操作', render: (_: unknown, producer: ContentProducer) => <Space><Button onClick={() => open(producer)}>修改姓名</Button><Button onClick={() => void toggle(producer)}>{producer.is_active ? '停用' : '启用'}</Button></Space> },
      ]} />
    </Space>
    <Modal title={editing === 'new' ? '新增生成者' : '修改生成者'} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} confirmLoading={saving} okButtonProps={{ disabled: !name.trim() }}>
      <Input value={name} onChange={event => setName(event.target.value)} maxLength={60} placeholder="请输入姓名" onPressEnter={() => void save()} />
    </Modal>
  </Card>;
}
