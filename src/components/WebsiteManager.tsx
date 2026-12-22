import { useState, useMemo, useRef } from 'react';
import { Alert, Card, Table, Button, Input, InputNumber, Modal, Space, message, Popconfirm, Tag, Select, Tooltip } from 'antd';
import { PlusOutlined, DeleteOutlined, EditOutlined, SaveOutlined, CloseOutlined, SearchOutlined, ImportOutlined } from '@ant-design/icons';
import { useWebsites } from '../hooks/useWebsites';
import type { Website, WebsiteStatus, LutuituiMedia } from '../types';
import { WEBSITE_STATUS_OPTIONS } from '../types';
import MediaSearchModal from './MediaSearchModal';
import { findExistingWebsite, matchesWebsiteSearch, parseWebsiteImport, runWebsiteImport, type ExistingWebsiteName, type WebsiteImportAction } from '../utils/websiteImport';
import { websiteImportGateway } from '../services/websiteImport';

export default function WebsiteManager() {
  const { websites, loading, error: websiteError, createWebsite, updateWebsite, updateWebsiteStatus, deleteWebsite, refreshWebsites } = useWebsites();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingData, setEditingData] = useState<Partial<Website>>({});
  const [isAdding, setIsAdding] = useState(false);
  const [newWebsite, setNewWebsite] = useState<Partial<Website>>({ name: '', platform: '', price: 0, status: undefined });
  const [saving, setSaving] = useState(false);
  const [statusFilter, setStatusFilter] = useState<WebsiteStatus | 'all'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importStatus, setImportStatus] = useState<WebsiteStatus>('round1_test');
  const [importChoices, setImportChoices] = useState<Record<number, 'skip' | 'overwrite'>>({});
  const [importCompletedLines, setImportCompletedLines] = useState<number[]>([]);
  const [importFailures, setImportFailures] = useState<Array<{ line: number; error: string }>>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSaving, setImportSaving] = useState(false);
  const [importExisting, setImportExisting] = useState<ExistingWebsiteName[]>([]);
  const [importExistingLoading, setImportExistingLoading] = useState(false);
  const [importExistingError, setImportExistingError] = useState<string | null>(null);
  const importLoadVersion = useRef(0);

  // 鹿推推搜索弹窗
  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [mediaModalTarget, setMediaModalTarget] = useState<'edit' | 'add' | null>(null);
  const [mediaSearchKeyword, setMediaSearchKeyword] = useState('');

  // 筛选后的网站列表
  const filteredWebsites = useMemo(() => {
    return websites.filter(site =>
      (statusFilter === 'all' || site.status === statusFilter)
      && matchesWebsiteSearch(site.name, searchTerm)
    );
  }, [websites, statusFilter, searchTerm]);

  const importRows = useMemo(() => parseWebsiteImport(importText), [importText]);
  const importPreview = useMemo(() => importRows.map(row => ({
    ...row, matches: findExistingWebsite(row.name, importExisting),
  })), [importRows, importExisting]);
  const importHasErrors = importPreview.some(row => row.error || row.matches.length > 1);

  const loadImportExisting = async () => {
    const version = ++importLoadVersion.current;
    setImportExistingLoading(true);
    try {
      const names = await websiteImportGateway.listNames();
      if (version === importLoadVersion.current) { setImportExisting(names); setImportExistingError(null); }
    } catch (cause) {
      if (version === importLoadVersion.current) setImportExistingError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (version === importLoadVersion.current) setImportExistingLoading(false);
    }
  };

  const openImport = () => {
    setImportText('');
    setImportChoices({});
    setImportCompletedLines([]);
    setImportFailures([]);
    setImportError(null);
    setImportExisting([]);
    setImportExistingError(null);
    setImportStatus(statusFilter === 'all' ? 'round1_test' : statusFilter);
    setImportOpen(true);
    void loadImportExisting();
  };

  const changeImportText = (text: string) => {
    setImportText(text);
    setImportChoices({});
    setImportCompletedLines([]);
    setImportFailures([]);
    setImportError(null);
  };

  const confirmImport = async () => {
    if (!importRows.length) { message.warning('请先粘贴三列网站数据'); return; }
    if (importHasErrors) { message.error('请先修正预览中标红的行'); return; }
    if (importExistingLoading || importExistingError) { message.error('请先成功读取现有网站名单'); return; }
    const pending = importPreview.filter(row => !importCompletedLines.includes(row.line));
    if (!pending.length) { message.info('本次没有待导入的网站'); return; }
    const planned = pending.map(row => {
      const action: WebsiteImportAction = row.matches.length ? (importChoices[row.line] || 'skip') : 'add';
      return { ...row, action, expectedExistingId: row.matches[0]?.id || null };
    });
    setImportSaving(true);
    setImportError(null);
    try {
      const result = await runWebsiteImport(planned, importStatus, websiteImportGateway);
      const completed = [...result.createdLines, ...result.overwrittenLines, ...result.skippedLines];
      setImportCompletedLines(previous => [...new Set([...previous, ...completed])]);
      setImportFailures(result.failures);
      if (result.createdLines.length || result.overwrittenLines.length) await refreshWebsites();
      if (result.failures.length) await loadImportExisting();
      const summary = `新增 ${result.createdLines.length} 个、覆盖 ${result.overwrittenLines.length} 个、跳过 ${result.skippedLines.length} 个`;
      if (result.failures.length) {
        message.warning(`${summary}；${result.failures.length} 个失败，请查看并重试`);
      } else {
        message.success(`批量导入完成：${summary}`);
        setStatusFilter(importStatus);
        setImportOpen(false);
      }
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setImportError(detail);
      message.error(`批量导入失败：${detail}`);
    } finally {
      setImportSaving(false);
    }
  };

  const formatDateTime = (dateStr: string) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const startEdit = (record: Website) => {
    setEditingId(record.id);
    setEditingData({ ...record });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditingData({});
  };

  const saveEdit = async () => {
    if (!editingData.name?.trim()) {
      message.error('请输入网站名称');
      return;
    }
    if (!editingData.platform?.trim()) {
      message.error('请输入投稿平台');
      return;
    }
    if (editingData.price === undefined || editingData.price < 0) {
      message.error('请输入有效的发布单价');
      return;
    }

    setSaving(true);
    try {
      await updateWebsite(editingId!, {
        name: editingData.name.trim(),
        platform: editingData.platform.trim(),
        price: editingData.price,
        lutuitui_media_id: editingData.lutuitui_media_id,
        lutuitui_media_name: editingData.lutuitui_media_name,
        lutuitui_media_source: editingData.lutuitui_media_source,
      });
      setEditingId(null);
      setEditingData({});
      message.success('保存成功');
    } catch {
      message.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (id: string, status: WebsiteStatus) => {
    try {
      await updateWebsiteStatus(id, status);
      message.success('状态更新成功');
    } catch {
      message.error('状态更新失败');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteWebsite(id);
      message.success('删除成功');
    } catch {
      message.error('删除失败');
    }
  };

  const startAdd = () => {
    setIsAdding(true);
    setNewWebsite({ name: '', platform: '', price: 0, status: undefined });
  };

  const cancelAdd = () => {
    setIsAdding(false);
    setNewWebsite({ name: '', platform: '', price: 0, status: undefined });
  };

  const confirmAdd = async () => {
    if (!newWebsite.name?.trim()) {
      message.error('请输入网站名称');
      return;
    }
    if (!newWebsite.platform?.trim()) {
      message.error('请输入投稿平台');
      return;
    }
    if (newWebsite.price === undefined || newWebsite.price < 0) {
      message.error('请输入有效的发布单价');
      return;
    }
    if (!newWebsite.status) {
      message.error('请选择网站状态');
      return;
    }

    setSaving(true);
    try {
      await createWebsite({
        name: newWebsite.name.trim(),
        platform: newWebsite.platform.trim(),
        price: newWebsite.price,
        status: newWebsite.status,
        lutuitui_media_id: newWebsite.lutuitui_media_id,
        lutuitui_media_name: newWebsite.lutuitui_media_name,
        lutuitui_media_source: newWebsite.lutuitui_media_source,
      });
      setIsAdding(false);
      setNewWebsite({ name: '', platform: '', price: 0, status: undefined });
      message.success('添加成功');
    } catch {
      message.error('添加失败');
    } finally {
      setSaving(false);
    }
  };

  // 打开鹿推推搜索弹窗
  const openMediaSearch = (target: 'edit' | 'add') => {
    setMediaModalTarget(target);
    const name = target === 'edit' ? editingData.name : newWebsite.name;
    setMediaSearchKeyword(name || '');
    setMediaModalOpen(true);
  };

  // 选中媒体后的回调
  const onMediaSelect = (media: Pick<LutuituiMedia, 'id' | 'name' | 'platformName' | 'regionName' | 'costPrice' | 'source'>) => {
    const update: Partial<Website> = {
      lutuitui_media_id: media.id,
      lutuitui_media_name: `${media.name} (${media.platformName}·${media.regionName}·¥${media.costPrice})`,
      lutuitui_media_source: media.source || null,
    };
    if (mediaModalTarget === 'edit') {
      setEditingData(prev => ({ ...prev, ...update }));
    } else {
      setNewWebsite(prev => ({ ...prev, ...update }));
    }
  };

  // 清除已绑定的鹿推推媒体
  const clearMediaBinding = (target: 'edit' | 'add') => {
    if (target === 'edit') {
      setEditingData(prev => ({ ...prev, lutuitui_media_id: null, lutuitui_media_name: null, lutuitui_media_source: null }));
    } else {
      setNewWebsite(prev => ({ ...prev, lutuitui_media_id: undefined, lutuitui_media_name: undefined, lutuitui_media_source: undefined }));
    }
    message.info('已解除绑定');
  };

  const columns = [
    {
      title: '网站名称',
      dataIndex: 'name',
      key: 'name',
      width: 160,
      render: (text: string, record: Website) => {
        if (editingId === record.id) {
          return (
            <Input
              value={editingData.name}
              onChange={(e) => setEditingData({ ...editingData, name: e.target.value })}
              placeholder="网站名称"
            />
          );
        }
        return <Tag color="blue">{text}</Tag>;
      },
    },
    {
      title: '投稿平台',
      dataIndex: 'platform',
      key: 'platform',
      width: 120,
      render: (text: string, record: Website) => {
        if (editingId === record.id) {
          return (
            <Input
              value={editingData.platform}
              onChange={(e) => setEditingData({ ...editingData, platform: e.target.value })}
              placeholder="投稿平台"
            />
          );
        }
        return text;
      },
    },
    {
      title: '发布单价（元）',
      dataIndex: 'price',
      key: 'price',
      width: 120,
      render: (price: number, record: Website) => {
        if (editingId === record.id) {
          return (
            <InputNumber
              value={editingData.price}
              onChange={(value) => setEditingData({ ...editingData, price: value || 0 })}
              min={0}
              precision={2}
              style={{ width: 100 }}
              placeholder="单价"
            />
          );
        }
        return <Tag color="green">¥{price.toFixed(2)}</Tag>;
      },
    },
    {
      title: '鹿推推媒体',
      dataIndex: 'lutuitui_media_name',
      key: 'lutuitui_media',
      width: 220,
      render: (_text: string | null, record: Website) => {
        if (editingId === record.id) {
          return (
            <Space size={4}>
              {editingData.lutuitui_media_name ? (
                <>
                  <Tooltip title={editingData.lutuitui_media_name}>
                    <Tag color="purple" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'default' }}>
                      {editingData.lutuitui_media_name}
                    </Tag>
                  </Tooltip>
                  <Button size="small" type="link" danger onClick={() => clearMediaBinding('edit')}>解除</Button>
                </>
              ) : (
                <Button
                  size="small"
                  icon={<SearchOutlined />}
                  onClick={() => openMediaSearch('edit')}
                >
                  搜索绑定
                </Button>
              )}
            </Space>
          );
        }
        return record.lutuitui_media_name ? (
          <Tooltip title={record.lutuitui_media_name}>
            <Tag color="purple" style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'default' }}>
              {record.lutuitui_media_name}
            </Tag>
          </Tooltip>
        ) : (
          <Tag color="default">未绑定</Tag>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: WebsiteStatus, record: Website) => {
        if (editingId === record.id) {
          return (
            <Select
              value={editingData.status}
              onChange={(value) => setEditingData({ ...editingData, status: value })}
              style={{ width: 100 }}
              options={WEBSITE_STATUS_OPTIONS.map(o => ({ label: o.label, value: o.value }))}
            />
          );
        }
        return (
          <Select
            value={status}
            onChange={(value) => handleStatusChange(record.id, value)}
            style={{ width: 100 }}
            options={WEBSITE_STATUS_OPTIONS.map(o => ({ label: o.label, value: o.value }))}
          />
        );
      },
    },
    {
      title: '状态更新时间',
      dataIndex: 'status_updated_at',
      key: 'status_updated_at',
      width: 150,
      render: (date: string) => formatDateTime(date),
    },
    {
      title: '创建日期',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 150,
      render: (date: string) => formatDateTime(date),
    },
    {
      title: '操作',
      key: 'action',
      width: 140,
      render: (_: unknown, record: Website) => {
        if (editingId === record.id) {
          return (
            <Space>
              <Button
                type="primary"
                size="small"
                icon={<SaveOutlined />}
                onClick={saveEdit}
                loading={saving}
              >
                保存
              </Button>
              <Button
                size="small"
                icon={<CloseOutlined />}
                onClick={cancelEdit}
              >
                取消
              </Button>
            </Space>
          );
        }
        return (
          <Space>
            <Button
              type="text"
              size="small"
              icon={<EditOutlined />}
              onClick={() => startEdit(record)}
            >
              编辑
            </Button>
            <Popconfirm
              title="确认删除"
              description="确定要删除这个网站吗？"
              onConfirm={() => handleDelete(record.id)}
              okText="删除"
              cancelText="取消"
            >
              <Button
                type="text"
                danger
                size="small"
                icon={<DeleteOutlined />}
              >
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  return (
    <div style={{ maxWidth: 1200, margin: '0 auto', padding: '24px' }}>
      <Card
        title="发布网站管理"
        bordered={false}
        extra={
          !isAdding && (
            <Space>
              <Button icon={<ImportOutlined />} onClick={openImport}>批量导入</Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={startAdd}>添加网站</Button>
            </Space>
          )
        }
      >
        {/* 状态筛选 */}
        <div style={{ marginBottom: 16 }}>
          <Space wrap>
            <span>筛选状态：</span>
            <Select
              value={statusFilter}
              onChange={setStatusFilter}
              style={{ width: 140 }}
              options={[
                { label: '全部', value: 'all' },
                ...WEBSITE_STATUS_OPTIONS.map(o => ({ label: o.label, value: o.value })),
              ]}
            />
            <Input
              value={searchTerm}
              onChange={event => setSearchTerm(event.target.value)}
              placeholder="搜索网站名称"
              prefix={<SearchOutlined />}
              allowClear
              style={{ width: 240 }}
            />
            <span style={{ color: '#999' }}>
              显示 {filteredWebsites.length} / {websites.length} 个网站
            </span>
          </Space>
        </div>
        {websiteError && <Alert type="error" showIcon title={`读取网站失败：${websiteError}`} style={{ marginBottom: 16 }} />}

        {isAdding && (
          <Card size="small" style={{ marginBottom: 16, background: '#f6ffed' }}>
            <Space direction="vertical" style={{ width: '100%' }} size="small">
              <Space wrap>
                <Input
                  value={newWebsite.name}
                  onChange={(e) => setNewWebsite({ ...newWebsite, name: e.target.value })}
                  placeholder="网站名称"
                  style={{ width: 140 }}
                />
                <Input
                  value={newWebsite.platform}
                  onChange={(e) => setNewWebsite({ ...newWebsite, platform: e.target.value })}
                  placeholder="投稿平台"
                  style={{ width: 140 }}
                />
                <InputNumber
                  value={newWebsite.price}
                  onChange={(value) => setNewWebsite({ ...newWebsite, price: value || 0 })}
                  min={0}
                  precision={2}
                  style={{ width: 100 }}
                  placeholder="单价"
                  prefix="¥"
                />
                <Select
                  value={newWebsite.status}
                  onChange={(value) => setNewWebsite({ ...newWebsite, status: value })}
                  style={{ width: 140 }}
                  placeholder="请选择状态"
                  options={WEBSITE_STATUS_OPTIONS.map(o => ({ label: o.label, value: o.value }))}
                />
              </Space>
              <Space>
                {newWebsite.lutuitui_media_name ? (
                  <>
                    <Tag color="purple">{newWebsite.lutuitui_media_name}</Tag>
                    <Button size="small" onClick={() => openMediaSearch('add')}>更换</Button>
                    <Button size="small" danger onClick={() => clearMediaBinding('add')}>解除</Button>
                  </>
                ) : (
                  <Button size="small" icon={<SearchOutlined />} onClick={() => openMediaSearch('add')}>
                    绑定鹿推推媒体
                  </Button>
                )}
              </Space>
              <Space>
                <Button type="primary" icon={<PlusOutlined />} onClick={confirmAdd} loading={saving}>
                  确认添加
                </Button>
                <Button icon={<CloseOutlined />} onClick={cancelAdd}>
                  取消
                </Button>
              </Space>
            </Space>
          </Card>
        )}

        <Table
          dataSource={filteredWebsites}
          columns={columns}
          rowKey="id"
          loading={loading}
          pagination={false}
          scroll={{ x: 1150 }}
          locale={{ emptyText: '暂无网站数据，请点击右上角添加' }}
        />
      </Card>

      <Modal
        title="批量导入发布网站"
        open={importOpen}
        onCancel={() => { if (!importSaving) { importLoadVersion.current++; setImportOpen(false); } }}
        onOk={confirmImport}
        okText={importFailures.length ? '重试未完成的行' : '确认导入'}
        okButtonProps={{ loading: importSaving, disabled: !importRows.length || importHasErrors || importExistingLoading || !!importExistingError }}
        cancelButtonProps={{ disabled: importSaving }}
        width={960}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <div>从表格复制三列后粘贴：网站名称、投稿平台、发布单价。可带表头；整批网站使用同一个状态。</div>
          <Input.TextArea
            value={importText}
            onChange={event => changeImportText(event.target.value)}
            rows={6}
            disabled={importSaving}
            placeholder={'网站名称\t投稿平台\t发布单价\n示例网站\t投稿平台A\t100'}
          />
          <Space>
            <span>整批网站状态：</span>
            <Select
              value={importStatus}
              onChange={setImportStatus}
              disabled={importSaving}
              style={{ width: 150 }}
              options={WEBSITE_STATUS_OPTIONS.map(option => ({ label: option.label, value: option.value }))}
            />
            <span>共 {importRows.length} 行；待处理 {importRows.length - importCompletedLines.length} 行</span>
          </Space>
          <div style={{ color: '#666' }}>同名网站默认跳过；可逐行改为覆盖。覆盖会保留网站 ID 和原有媒体绑定，并更新创建日期。</div>
          {importError && <Alert type="error" showIcon title={importError} />}
          {importExistingError && <Alert type="error" showIcon title={importExistingError} action={<Button size="small" onClick={() => void loadImportExisting()}>重试</Button>} />}
          {importFailures.length > 0 && <Alert type="error" showIcon title={`${importFailures.length} 行导入失败`} description={importFailures.map(failure => (
            <div key={failure.line}>第 {failure.line} 行：{failure.error}</div>
          ))} />}
          <Table
            size="small"
            rowKey="line"
            dataSource={importPreview}
            loading={importExistingLoading}
            pagination={{ pageSize: 10 }}
            scroll={{ x: 740 }}
            columns={[
              { title: '行', dataIndex: 'line', width: 55 },
              { title: '网站名称', dataIndex: 'name', width: 175, ellipsis: true },
              { title: '投稿平台', dataIndex: 'platform', width: 145, ellipsis: true },
              { title: '发布单价', dataIndex: 'price', width: 105, render: (price: number | null) => price === null ? '-' : `¥${price.toFixed(2)}` },
              { title: '结果与处理', width: 255, render: (_: unknown, row: typeof importPreview[number]) => {
                if (row.error) return <Tag color="red">{row.error}</Tag>;
                if (row.matches.length > 1) return <Tag color="red">库中有多个同名网站，请先处理</Tag>;
                if (importCompletedLines.includes(row.line)) return <Tag color="green">本次已处理</Tag>;
                if (!row.matches.length) return <Tag color="green">新增</Tag>;
                return <Space size="small">
                  <Tag color="orange">与现有网站同名</Tag>
                  <Select
                    size="small"
                    value={importChoices[row.line] || 'skip'}
                    onChange={value => setImportChoices(previous => ({ ...previous, [row.line]: value }))}
                    style={{ width: 78 }}
                    options={[{ label: '跳过', value: 'skip' }, { label: '覆盖', value: 'overwrite' }]}
                  />
                </Space>;
              } },
            ]}
          />
        </Space>
      </Modal>

      <MediaSearchModal
        open={mediaModalOpen}
        onClose={() => setMediaModalOpen(false)}
        onSelect={onMediaSelect}
        initialKeyword={mediaSearchKeyword}
      />
    </div>
  );
}
