import { useState, useEffect, useMemo, useRef } from 'react';
import { Form, Input, Select, DatePicker, InputNumber, Button, Card, message, Space, Tabs, Table, Tag, Divider, Typography, Collapse, Modal, Empty, Row, Col, Badge, Popconfirm, Checkbox, DatePicker as AntDatePicker, Tooltip, Dropdown, Alert } from 'antd';
import { PlusOutlined, MinusOutlined, DeleteOutlined, CopyOutlined, CheckCircleOutlined, SettingOutlined, EyeOutlined, CalendarOutlined, FilterOutlined, ExclamationCircleOutlined, ColumnHeightOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { invalidateTasksCache, useTasks } from '../hooks/useSupabase';
import { useWebsites } from '../hooks/useWebsites';
import { usePrompts } from '../hooks/usePrompts';
import { supabase } from '../supabase';
import { CITIES, WEBSITES as DEFAULT_WEBSITES, type Article } from '../types';
import { deadlineTargetsForGroups, updateTaskDeadlines, type DeadlineUpdateFailure } from '../utils/batchTaskDeadline';
import { updateTaskDeadlineIfIncomplete } from '../services/batchTaskDeadline';
import { useContentProducers } from '../hooks/useContentProducers';
import { articleProducerId, buildBatchTasks, isBlankDraftArticle, summarizeBatchAssignments, updateArticleProducerAssignments, validateBatchAssignmentTargets, type ProducerAssignmentFailure } from '../utils/batchAssignments';
import { reassignBlankDraftArticle, requireActiveProducer } from '../services/articleProducer';
import { batchCreationGateway } from '../services/batchCreation';
import { BATCH_CREATION_INTENT_KEY, createBatchOnce, parseBatchCreationIntent, prepareBatchCreationIntent, type BatchCreationIntent, type BatchCreationProgress, type BatchCreationTask } from '../utils/batchCreation';
import { matchesCreatedTaskArticleSearch, visibleCreatedTaskIds } from '../utils/createdTaskSearch';

const { TextArea } = Input;
const { Text, Title } = Typography;
const { Panel } = Collapse;

// 草稿存储键
const DRAFT_STORAGE_KEY = 'batch_task_draft';

// 批量创建全部成功后，向飞书群发送一条汇总通知（webhook 保存在服务端）
const sendBatchCreatedNotification = async (tasks: any[]) => {
  const apiUrl = import.meta.env.VITE_API_URL || window.location.origin;
  const response = await fetch(`${apiUrl}/api/send-feishu-notification`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'task_created',
      tasks: tasks.map((t) => ({
        city: t.city,
        quantity: t.quantity || 1,
        deadline: t.deadline,
      })),
    }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || `发送失败: ${response.status}`);
  }
};

// 从 Supabase 读取提示词类型
const usePromptTypes = () => {
  const { prompts } = usePrompts();
  // 转换为组件需要的格式
  return prompts.map(p => ({
    id: p.id,
    type: p.type,
    content: p.content,
    exampleUrl: p.example_url || '',
    createdAt: p.created_at,
  }));
};

// 自定义提示词类型选择组件
function PromptTypeSelect({
  value,
  onChange,
  placeholder = "请选择文章提示词类型",
  size = "large"
}: {
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  size?: "large" | "middle" | "small";
}) {
  const promptTypes = usePromptTypes();

  if (promptTypes.length === 0) {
    return (
      <Select
        value={value}
        onChange={onChange}
        placeholder="暂无提示词类型，请先在「文章提示词管理」中添加"
        style={{ width: '100%' }}
        size={size}
        disabled
      />
    );
  }

  return (
    <Select
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      style={{ width: '100%' }}
      size={size}
    >
      {promptTypes.map((prompt) => (
        <Select.Option key={prompt.id} value={prompt.id}>
          {prompt.type}
        </Select.Option>
      ))}
    </Select>
  );
}

// 自定义网站选择组件 - 从 Supabase 读取已管理的网站
function CustomWebsiteSelect({
  value = [],
  onChange,
  placeholder = "请选择发布网站"
}: {
  value?: string[];
  onChange?: (value: string[]) => void;
  placeholder?: string;
}) {
  const { websites, loading } = useWebsites();

  // 转换为 Select 需要的格式
  const websiteOptions = websites.map(w => ({
    value: w.id,
    label: `${w.name} (${w.platform})`,
  }));

  // 获取显示标签
  const getTagLabel = (id: string) => {
    const site = websites.find(w => w.id === id);
    return site ? `${site.name} (${site.platform})` : id;
  };

  return (
    <Select
      mode="multiple"
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      style={{ width: '100%' }}
      loading={loading}
      showSearch
      filterOption={(input, option) =>
        String(option?.children ?? '').toLowerCase().includes(input.toLowerCase())
      }
      tokenSeparators={[]}
      tagRender={(props) => {
        const { value: tagValue, closable, onClose } = props;
        return (
          <Tag
            color="blue"
            closable={closable}
            onClose={onClose}
            style={{ marginRight: 3 }}
          >
            {getTagLabel(tagValue as string)}
          </Tag>
        );
      }}
    >
      {websiteOptions.map(site => (
        <Select.Option key={site.value} value={site.value}>
          {site.label}
        </Select.Option>
      ))}
    </Select>
  );
}

// 单条文章配置
interface ArticleConfig {
  id: string;
  city: string;
  type: string;
  typeLabel: string;
  websites: string[];
  writingSuggestions: string;
}

// 数量矩阵行 - 动态根据提示词类型生成
type QuantityRow = {
  city: string;
} & {
  [key: string]: number | string;
};

// 单个任务表单
function SingleTaskForm({ onSubmit, loading }: { onSubmit: (values: any) => void; loading: boolean }) {
  const [form] = Form.useForm();

  const handleSubmit = async (values: any) => {
    await onSubmit({
      city: values.city,
      quantity: values.quantity,
      websites: values.websites,
      prompt_type: values.prompt_type,
      writing_suggestions: values.writing_suggestions || null,
      deadline: values.deadline.format('YYYY-MM-DD'),
      status: 'pending',
      created_by: '任务创建者',
    });
    form.resetFields();
  };

  return (
    <Form
      form={form}
      layout="vertical"
      onFinish={handleSubmit}
      initialValues={{ quantity: 1 }}
    >
      <Space direction="vertical" style={{ width: '100%' }} size="large">
        <Form.Item
          name="city"
          label="发布城市"
          rules={[{ required: true, message: '请选择发布城市' }]}
        >
          <Select placeholder="请选择发布城市" size="large">
            {CITIES.map(city => (
              <Select.Option key={city} value={city}>{city}</Select.Option>
            ))}
          </Select>
        </Form.Item>

        <Form.Item
          name="quantity"
          label="发布数量"
          rules={[{ required: true, message: '请输入发布数量' }]}
        >
          <InputNumber
            min={1}
            max={100}
            style={{ width: '100%' }}
            size="large"
            placeholder="请输入需要发布的文章数量"
          />
        </Form.Item>

            <Form.Item
              name="websites"
              label="发布网站"
              rules={[{ required: true, message: '请选择发布网站' }]}
            >
              <CustomWebsiteSelect placeholder="请选择或添加发布网站" />
            </Form.Item>

        <Form.Item
          name="prompt_type"
          label="文章提示词类型"
          rules={[{ required: true, message: '请选择文章提示词类型' }]}
        >
          <PromptTypeSelect />
        </Form.Item>

        <Form.Item
          name="writing_suggestions"
          label="文章写作建议"
        >
          <TextArea
            rows={4}
            placeholder="请输入文章写作建议（可选）"
            showCount
            maxLength={500}
          />
        </Form.Item>

        <Form.Item
          name="deadline"
          label="文章完成日期"
          rules={[{ required: true, message: '请设置文章完成日期' }]}
        >
          <DatePicker
            style={{ width: '100%' }}
            size="large"
            disabledDate={(current) => current && current < dayjs().startOf('day')}
          />
        </Form.Item>

        <Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            icon={<PlusOutlined />}
            loading={loading}
            block
          >
            创建任务
          </Button>
        </Form.Item>
      </Space>
    </Form>
  );
}

// 网站配置项
interface WebsiteConfig {
  websiteId: string;
  count: number;
  notes: string[]; // 每篇文章的备注
  producerId?: string;
}

// 批量任务行数据
interface BatchTaskRow {
  id: string;
  city: string;
  totalCount: number;
  deadline: dayjs.Dayjs;
  promptTypeConfigs: Record<string, WebsiteConfig[]>; // key: promptTypeId
}

// 提示词分类函数
function classifyPromptType(typeName: string): 'original' | 'multi' | 'online' {
  if (typeName.includes('在线')) return 'online';
  if (typeName.includes('多特点')) return 'multi';
  return 'original';
}

// 批量任务创建 - 新设计
function BatchTaskForm({ onSubmit, loading, hideCreatedTab = false }: { onSubmit: (tasks: BatchCreationTask[], intent: BatchCreationIntent, onProgress: (progress: BatchCreationProgress) => void) => Promise<BatchCreationProgress>; loading: boolean; hideCreatedTab?: boolean }) {
  const [activeTab, setActiveTab] = useState<'create' | 'created'>('create');
  const [categoryTab, setCategoryTab] = useState<'all' | 'original' | 'multi' | 'online'>('all');
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [detailModalVisible, setDetailModalVisible] = useState(false);
  const [detailRowId, setDetailRowId] = useState<string | null>(null);
  const [activePromptType, setActivePromptType] = useState<string>('');
  // 提示词列收起状态：仅影响界面显示，不改动 promptTypeConfigs 里的任何数据；刷新后恢复全部展开
  const [collapsedTypes, setCollapsedTypes] = useState<Record<string, boolean>>({});
  const promptTypes = usePromptTypes();
  const { websites: managedWebsites } = useWebsites();
  const { producers, loading: producersLoading, error: producersError, refreshProducers } = useContentProducers();

  // 按分类过滤提示词类型
  const filteredPromptTypes = useMemo(() => {
    if (categoryTab === 'all') return promptTypes;
    return promptTypes.filter(pt => classifyPromptType(pt.type) === categoryTab);
  }, [promptTypes, categoryTab]);

  // 创建空行
  const createEmptyRow = (): BatchTaskRow => {
    const configs: Record<string, WebsiteConfig[]> = {};
    promptTypes.forEach(type => {
      configs[type.id] = [];
    });
    return {
      id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
      city: '',
      totalCount: 0,
      deadline: dayjs(),
      promptTypeConfigs: configs,
    };
  };

  const [rows, setRows] = useState<BatchTaskRow[]>([createEmptyRow()]);
  const previewTasks = useMemo(() => buildBatchTasks(rows), [rows]);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const restorationChecked = useRef(false);
  const restoredThisMount = useRef(false);
  const creatingRef = useRef(false);
  const [creating, setCreating] = useState(false);
  const [creationProgress, setCreationProgress] = useState<BatchCreationProgress | null>(null);
  const [creationError, setCreationError] = useState<string | null>(null);
  const [pendingIntent, setPendingIntent] = useState<BatchCreationIntent | null>(null);

  // 页面加载时恢复草稿
  useEffect(() => {
    if (restorationChecked.current) return; // 本次挂载仅检查一次，损坏的记录也不会触发反复渲染
    restorationChecked.current = true;
    
    try {
      const intent = parseBatchCreationIntent(localStorage.getItem(BATCH_CREATION_INTENT_KEY));
      setPendingIntent(intent?.started ? intent : null);
      const savedDraft = intent?.started ? intent.rows : localStorage.getItem(DRAFT_STORAGE_KEY);
      if (savedDraft) {
        const draft = JSON.parse(savedDraft);
        if (Array.isArray(draft) && draft.length > 0) {
          // 将 deadline 字符串转换为 dayjs 对象
          const restoredRows = draft.map((row: any) => ({
            ...row,
            deadline: dayjs(row.deadline),
          }));
          setRows(restoredRows);
          restoredThisMount.current = true;
          setDraftRestored(true);
          message.info(intent?.started ? '已恢复上次未完成的批次，可重新预览后继续创建' : '已恢复上次保存的草稿');
        }
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      console.error('恢复批量创建记录失败:', e);
      message.error(`恢复批量创建记录失败：${detail}`);
    }
  }, [draftRestored]);

  // 当提示词类型变化时，如果还没有恢复过草稿，则初始化数据
  useEffect(() => {
    if (promptTypes.length > 0 && !draftRestored && !restoredThisMount.current) {
      // 只有在没有恢复过草稿时才创建空行
      const configs: Record<string, WebsiteConfig[]> = {};
      promptTypes.forEach(type => {
        configs[type.id] = [];
      });
      setRows([{
        id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
        city: '',
        totalCount: 0,
        deadline: dayjs(),
        promptTypeConfigs: configs,
      }]);
    }
  }, [promptTypes.length, draftRestored]);

  // 添加行
  const addRow = () => {
    setRows([...rows, createEmptyRow()]);
  };

  // 删除行
  const removeRow = (id: string) => {
    if (rows.length <= 1) {
      message.warning('至少保留一行');
      return;
    }
    setRows(rows.filter(r => r.id !== id));
    setSelectedRowKeys(selectedRowKeys.filter(k => k !== id));
  };

  // 删除选中行
  const removeSelectedRows = () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先选择要删除的行');
      return;
    }
    if (rows.length - selectedRowKeys.length < 1) {
      message.warning('至少保留一行');
      return;
    }
    setRows(rows.filter(r => !selectedRowKeys.includes(r.id)));
    setSelectedRowKeys([]);
  };

  // 更新行数据
  const updateRow = (id: string, updates: Partial<BatchTaskRow>) => {
    setRows(rows.map(row => row.id === id ? { ...row, ...updates } : row));
  };

  // 更新城市的网站配置
  const updateWebsiteConfig = (rowId: string, promptTypeId: string, configs: WebsiteConfig[]) => {
    setRows(rows.map(row => {
      if (row.id !== rowId) return row;
      const newConfigs = { ...row.promptTypeConfigs, [promptTypeId]: configs };
      // 重新计算总数
      let total = 0;
      Object.values(newConfigs).forEach(typeConfigs => {
        typeConfigs.forEach(c => total += c.count);
      });
      return { ...row, promptTypeConfigs: newConfigs, totalCount: total };
    }));
  };

  // 获取网站名称
  const getWebsiteName = (id: string) => {
    const site = managedWebsites.find(w => w.id === id);
    return site ? `${site.name} (${site.platform})` : id;
  };

  // 渲染网站配置单元格 - 可点击编辑
  const renderWebsiteCell = (row: BatchTaskRow, promptTypeId: string) => {
    const configs = row.promptTypeConfigs[promptTypeId] || [];
    const totalCount = configs.reduce((sum, c) => sum + c.count, 0);
    
    if (totalCount === 0) {
      return (
        <Button 
          type="link" 
          size="small" 
          onClick={() => {
            setDetailRowId(row.id);
            setActivePromptType(promptTypeId);
            setDetailModalVisible(true);
          }}
        >
          配置网站
        </Button>
      );
    }

    return (
      <Space direction="vertical" size="small" style={{ width: '100%' }}>
        {configs.filter(c => c.count > 0).map((config, idx) => (
          <div key={idx}>
            <Tag>{getWebsiteName(config.websiteId)} × {config.count}</Tag>
          </div>
        ))}
        <Button 
          type="link" 
          size="small"
          onClick={() => {
            setDetailRowId(row.id);
            setActivePromptType(promptTypeId);
            setDetailModalVisible(true);
          }}
        >
          编辑
        </Button>
      </Space>
    );
  };

  // 处理城市批量粘贴
  const handleCityPaste = (rowId: string, pasteText: string) => {
    const cities = pasteText.split(/[\n,，;；]/).map(c => c.trim()).filter(c => c);
    if (cities.length === 0) return;
    
    const rowIndex = rows.findIndex(r => r.id === rowId);
    if (rowIndex === -1) return;
    
    const newRows = [...rows];
    
    // 第一个城市填入当前行
    newRows[rowIndex] = { ...newRows[rowIndex], city: cities[0] };
    
    // 剩余的城市自动添加新行
    for (let i = 1; i < cities.length; i++) {
      const newRow = createEmptyRow();
      newRow.city = cities[i];
      // 复制当前行的其他配置
      newRow.totalCount = newRows[rowIndex].totalCount;
      newRow.deadline = newRows[rowIndex].deadline;
      newRow.promptTypeConfigs = JSON.parse(JSON.stringify(newRows[rowIndex].promptTypeConfigs));
      newRows.splice(rowIndex + i, 0, newRow);
    }
    
    setRows(newRows);
    message.success(`已粘贴 ${cities.length} 个城市`);
  };

  // 使用全局变量存储复制的配置（避免剪贴板权限问题）
  const [copiedConfig, setCopiedConfig] = useState<{ configs: WebsiteConfig[]; sourceKey: string } | null>(null);

  // 复制提示词配置
  const copyPromptConfig = (row: BatchTaskRow, promptTypeId: string) => {
    const configs = row.promptTypeConfigs[promptTypeId] || [];
    setCopiedConfig({ configs: JSON.parse(JSON.stringify(configs)), sourceKey: `${row.id}-${promptTypeId}` });
    message.success('配置已复制，点击其他格的"粘贴"按钮即可应用');
  };

  // 粘贴提示词配置
  const pastePromptConfig = (rowId: string, promptTypeId: string) => {
    if (!copiedConfig) {
      message.error('请先复制一个配置');
      return;
    }
    
    // 防止粘贴到同一个格
    if (copiedConfig.sourceKey === `${rowId}-${promptTypeId}`) {
      message.warning('不能粘贴到同一个格');
      return;
    }
    
    updateWebsiteConfig(rowId, promptTypeId, copiedConfig.configs);
    message.success('配置已粘贴');
  };

  // 提示词列收起/展开（纯显示层操作）
  const toggleColumnCollapsed = (typeId: string) => {
    setCollapsedTypes(prev => ({ ...prev, [typeId]: !prev[typeId] }));
  };

  const collapseAllColumns = () => {
    const next: Record<string, boolean> = {};
    filteredPromptTypes.forEach(t => { next[t.id] = true; });
    setCollapsedTypes(next);
  };

  const expandAllColumns = () => {
    setCollapsedTypes({});
  };

  // 只收起"尚未配置任务"的列，已配置的列保持展开，避免误以为配置丢了
  const collapseUnconfiguredColumns = () => {
    const next: Record<string, boolean> = { ...collapsedTypes };
    filteredPromptTypes.forEach(t => {
      const configured = rows.some(r => (r.promptTypeConfigs[t.id] || []).some(c => c.count > 0));
      if (!configured) next[t.id] = true;
    });
    setCollapsedTypes(next);
  };

  // 表格列定义
  const columns = [
    {
      title: '城市',
      dataIndex: 'city',
      key: 'city',
      width: 70,
      fixed: 'left' as const,
      render: (city: string, record: BatchTaskRow) => (
        <Input
          value={city}
          placeholder="城市"
          onChange={(e) => updateRow(record.id, { city: e.target.value })}
          onPaste={(e) => {
            e.preventDefault();
            const pasteText = e.clipboardData.getData('text');
            handleCityPaste(record.id, pasteText);
          }}
          size="small"
          style={{ width: 60 }}
        />
      ),
    },
    {
      title: '文章总数',
      dataIndex: 'totalCount',
      key: 'totalCount',
      width: 90,
      render: (count: number, record: BatchTaskRow) => (
        <InputNumber
          min={0}
          value={count}
          onChange={(value) => updateRow(record.id, { totalCount: value || 0 })}
          style={{ width: 70 }}
          size="small"
        />
      ),
    },
    ...filteredPromptTypes.map(type => {
      const isCollapsed = !!collapsedTypes[type.id];
      return {
        title: (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={type.type}>
              {type.type}
            </span>
            <Tooltip title={isCollapsed ? '展开该列' : '收起该列'}>
              <Button
                type="text"
                size="small"
                style={{ padding: 0, minWidth: 18, height: 18, fontSize: 11, flexShrink: 0 }}
                icon={isCollapsed ? <PlusOutlined /> : <MinusOutlined />}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleColumnCollapsed(type.id);
                }}
              />
            </Tooltip>
          </div>
        ),
        key: type.id,
        width: isCollapsed ? 76 : 130,
        render: (_: any, record: BatchTaskRow) => {
          const configs = record.promptTypeConfigs[type.id] || [];
          const totalCount = configs.reduce((sum, c) => sum + c.count, 0);

          // 收起态：只显示已配篇数，点击即展开。配置数据始终保留在 promptTypeConfigs 中，不受收起影响
          if (isCollapsed) {
            return (
              <Tooltip title={`${type.type}：${totalCount > 0 ? `${totalCount} 篇（创建时会照常创建）` : '未配置'}，点击展开该列`}>
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, fontSize: 12, color: totalCount > 0 ? undefined : 'rgba(0,0,0,0.35)' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleColumnCollapsed(type.id);
                  }}
                >
                  {totalCount > 0 ? `${totalCount} 篇` : '未配'}
                </Button>
              </Tooltip>
            );
          }

        
        return (
          <div 
            style={{ 
              position: 'relative', 
              padding: '4px',
              background: totalCount > 0 ? '#f6ffed' : 'transparent',
              borderRadius: 4,
              width: 120, // 固定宽度防止被 Tag 撑开
              overflow: 'hidden',
            }}
          >
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              {totalCount > 0 && (
                <>
                  {configs.filter(c => c.count > 0).map((config, idx) => (
                    <Tag key={idx} color="blue" style={{ maxWidth: 110, display: 'inline-flex', alignItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      {(() => {
                        const fullName = getWebsiteName(config.websiteId);
                        // 尝试把括号及以后的内容截断，保留开头网站名 + ... + 数量
                        const match = fullName.match(/^([^（(]+[（(])/);
                        const prefix = match ? match[1] : fullName.slice(0, 8);
                        return (
                          <>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 75, direction: 'ltr' }}>
                              {prefix}
                            </span>
                            <span style={{ flexShrink: 0, marginLeft: 4 }}>× {config.count}</span>
                          </>
                        );
                      })()}
                    </Tag>
                  ))}
                </>
              )}
              <Space size="small" style={{ flexWrap: 'nowrap' }}>
                <Button 
                  type="link" 
                  size="small"
                  style={{ padding: 0, fontSize: 12, minWidth: 24 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDetailRowId(record.id);
                    setActivePromptType(type.id);
                    setDetailModalVisible(true);
                  }}
                >
                  {totalCount === 0 ? '配置' : '编辑'}
                </Button>
                {totalCount > 0 && (
                  <Button 
                    type="link" 
                    size="small"
                    style={{ padding: 0, fontSize: 12, minWidth: 24 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      copyPromptConfig(record, type.id);
                    }}
                  >
                    复制
                  </Button>
                )}
                <Button 
                  type="link" 
                  size="small"
                  style={{ padding: 0, fontSize: 12, minWidth: 24 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    pastePromptConfig(record.id, type.id);
                  }}
                >
                  粘贴
                </Button>
                {totalCount > 0 && (
                  <Button 
                    type="link" 
                    size="small"
                    danger
                    style={{ padding: 0, fontSize: 12, minWidth: 24 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateWebsiteConfig(record.id, type.id, []);
                      message.success('已清空');
                    }}
                  >
                    清空
                  </Button>
                )}
              </Space>
            </Space>
          </div>
        );
        },
      };
    }),
    {
      title: '截止日期',
      dataIndex: 'deadline',
      key: 'deadline',
      width: 130,
      render: (deadline: dayjs.Dayjs, record: BatchTaskRow) => (
        <DatePicker
          value={deadline}
          onChange={(date) => updateRow(record.id, { deadline: date || dayjs() })}
          style={{ width: 110 }}
          size="small"
          format="MM-DD"
        />
      ),
    },
  ];

  // 行选择配置（fixed: true 让勾选框列与城市列一起固定在左侧，横向滚动时不会跑掉）
  const rowSelection = {
    selectedRowKeys,
    fixed: true as const,
    onChange: (newSelectedRowKeys: React.Key[]) => {
      setSelectedRowKeys(newSelectedRowKeys);
    },
  };

  // 打开详细配置
  const openDetailConfig = () => {
    if (selectedRowKeys.length !== 1) {
      message.warning('请选中一行进行详细配置');
      return;
    }
    setDetailRowId(selectedRowKeys[0] as string);
    setDetailModalVisible(true);
  };

  // 预览并创建
  const handlePreview = () => {
    if (creatingRef.current) { message.info('正在创建这批任务，请等待完成'); return; }
    if (producersLoading) { message.warning('正在读取生成者名单，请稍后重试'); return; }
    if (producersError) { message.error(producersError); return; }
    const configuredRows = rows.filter(row => Object.values(row.promptTypeConfigs).some(configs => configs.some(config => config.count > 0)));
    if (!configuredRows.length) {
      message.error('请至少配置一篇文章');
      return;
    }
    if (configuredRows.some(row => !row.city.trim())) { message.error('有已配置任务的行未填写城市'); return; }
    const tasks = previewTasks;
    const validationError = validateBatchAssignmentTargets(tasks, new Set(managedWebsites.map(site => site.id)), new Set(producers.filter(person => person.is_active).map(person => person.id)));
    if (validationError) { message.error(validationError); return; }
    if (!tasks.length) {
      message.error('没有可创建的任务');
      return;
    }
    try {
      const previous = parseBatchCreationIntent(localStorage.getItem(BATCH_CREATION_INTENT_KEY));
      const intent = prepareBatchCreationIntent(tasks, JSON.stringify(rows), previous, () => crypto.randomUUID());
      localStorage.setItem(BATCH_CREATION_INTENT_KEY, JSON.stringify(intent));
      setPendingIntent(intent.started ? intent : null);
      setCreationProgress(null);
      setCreationError(null);
      setPreviewVisible(true);
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    }
  };

  // 保存草稿
  const handleSaveDraft = () => {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(rows));
    message.success('草稿已保存');
  };

  // 清空草稿
  const clearDraft = () => {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  };

  const restorePendingBatch = () => {
    if (!pendingIntent?.started) return;
    try {
      const savedRows = JSON.parse(pendingIntent.rows);
      if (!Array.isArray(savedRows) || !savedRows.length) throw new Error('保存的批次配置无效');
      setRows(savedRows.map((row: BatchTaskRow) => ({ ...row, deadline: dayjs(row.deadline) })));
      setPreviewVisible(false);
      setCreationError(null);
      message.info('已恢复上次批次，请重新预览并继续创建');
    } catch (error) {
      message.error(`无法恢复上次批次：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const abandonPendingBatch = () => {
    try {
      localStorage.removeItem(BATCH_CREATION_INTENT_KEY);
      setPendingIntent(null);
      setCreationProgress(null);
      setCreationError(null);
      message.warning('已放弃上次批次的重试记录；此前可能已创建的任务仍保留在已创建列表');
    } catch (error) {
      message.error(`无法清除重试记录：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // 确认创建
  const handleCreate = async () => {
    if (creatingRef.current) { message.info('这批任务正在创建，本次点击不会重复提交'); return; }
    creatingRef.current = true;
    setCreating(true);
    setCreationError(null);
    const tasks = previewTasks;
    try {
      if (tasks.length === 0) throw new Error('没有可创建的任务');
      const previous = parseBatchCreationIntent(localStorage.getItem(BATCH_CREATION_INTENT_KEY));
      const intent = prepareBatchCreationIntent(tasks, JSON.stringify(rows), previous, () => crypto.randomUUID());
      localStorage.setItem(BATCH_CREATION_INTENT_KEY, JSON.stringify(intent));
      const latestProducers = await refreshProducers();
      const validationError = validateBatchAssignmentTargets(tasks, new Set(managedWebsites.map(site => site.id)), new Set(latestProducers.filter(person => person.is_active).map(person => person.id)));
      if (validationError) throw new Error(validationError);
      const startedIntent = { ...intent, started: true };
      localStorage.setItem(BATCH_CREATION_INTENT_KEY, JSON.stringify(startedIntent));
      setPendingIntent(startedIntent);
      const result = await onSubmit(tasks, startedIntent, setCreationProgress);
      if (result.recovered) message.info(`已核对并复用 ${result.recovered} 条先前写入的任务或文章，未重复创建`);
      try {
        clearDraft(); // 只有全部成功后才清空草稿
        localStorage.removeItem(BATCH_CREATION_INTENT_KEY);
        setPendingIntent(null);
      } catch (storageError) {
        message.warning(`任务已创建成功，但清除本地重试记录失败：${storageError instanceof Error ? storageError.message : String(storageError)}`);
      }
      setPreviewVisible(false);
      setRows([createEmptyRow()]);
      setSelectedRowKeys([]);
    } catch (error: any) {
      const detail = error?.message || '请检查网络或数据库';
      setCreationError(detail);
      message.error('创建失败: ' + detail);
      // 创建失败时不关闭弹窗、不清空草稿，保留用户数据
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  // 计算统计
  const stats = useMemo(() => {
    const totalCities = rows.filter(r => r.city).length;
    const totalArticles = rows.reduce((sum, r) => sum + r.totalCount, 0);
    const typeStats: Record<string, number> = {};
    rows.forEach(row => {
      Object.entries(row.promptTypeConfigs).forEach(([typeId, configs]) => {
        const count = configs.reduce((s, c) => s + c.count, 0);
        typeStats[typeId] = (typeStats[typeId] || 0) + count;
      });
    });
    return { totalCities, totalArticles, typeStats };
  }, [rows]);

  const previewSummary = summarizeBatchAssignments(previewTasks);
  const previewCityCount = new Set(previewTasks.map(task => task.city)).size;

  // 收起的列数量；以及"已收起但仍配了任务"的列（需要提醒用户，避免以为配置丢了）
  const collapsedCount = filteredPromptTypes.filter(t => collapsedTypes[t.id]).length;
  const collapsedWithTasks = filteredPromptTypes
    .filter(t => collapsedTypes[t.id] && (stats.typeStats[t.id] || 0) > 0);
  const collapsedTaskCount = collapsedWithTasks.reduce((s, t) => s + (stats.typeStats[t.id] || 0), 0);

  // 如果没有提示词类型，显示提示
  if (promptTypes.length === 0) {
    return (
      <Empty
        description={
          <Space direction="vertical" size="small">
            <Text>暂无提示词类型</Text>
            <Text type="secondary">请先在"内容生成者 → 文章提示词管理"中添加提示词类型</Text>
          </Space>
        }
      />
    );
  }

  const tabItems = [
    {
      key: 'create',
      label: '批量创建',
      children: (
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          {pendingIntent?.started && <Alert
            type="warning"
            showIcon
            title="上次批量创建尚未确认全部完成"
            description="已创建的任务和文章会在重试时核对并复用。请继续上次批次；若要开始不同的批次，先到已创建核对已有任务。"
            action={<Space>
              <Button size="small" onClick={restorePendingBatch}>恢复上次批次</Button>
              <Popconfirm title="放弃上次批次的重试记录？" description="已写入的任务不会删除；再创建相同配置可能重复。" onConfirm={abandonPendingBatch} okText="放弃" cancelText="取消">
                <Button size="small" danger>放弃重试</Button>
              </Popconfirm>
            </Space>}
          />}
          <Tabs
            activeKey={categoryTab}
            onChange={(key) => setCategoryTab(key as 'all' | 'original' | 'multi' | 'online')}
            size="small"
            items={[
              { key: 'all', label: '全部' },
              { key: 'original', label: '原本' },
              { key: 'multi', label: '多特点' },
              { key: 'online', label: '在线' },
            ]}
          />
          <Table
            rowSelection={rowSelection}
            dataSource={rows}
            columns={columns}
            pagination={false}
            size="small"
            bordered
            rowKey="id"
            scroll={{ x: 'max-content' }}
          />

          <Space>
            <Button type="primary" icon={<PlusOutlined />} onClick={addRow}>
              添加行
            </Button>
            <Button danger icon={<DeleteOutlined />} onClick={removeSelectedRows} disabled={selectedRowKeys.length === 0}>
              删除选中
            </Button>
            <Button icon={<SettingOutlined />} onClick={openDetailConfig} disabled={selectedRowKeys.length !== 1}>
              详细配置
            </Button>
            <Dropdown
              menu={{
                items: [
                  { key: 'collapse-all', icon: <MinusOutlined />, label: '全部收起', onClick: collapseAllColumns },
                  { key: 'expand-all', icon: <PlusOutlined />, label: '全部展开', onClick: expandAllColumns },
                  { key: 'collapse-empty', label: '收起未配置的项', onClick: collapseUnconfiguredColumns },
                ],
              }}
            >
              <Button icon={<ColumnHeightOutlined />}>
                提示词列{collapsedCount > 0 ? `（已收起 ${collapsedCount}）` : ''}
              </Button>
            </Dropdown>
            <Button icon={<CopyOutlined />} onClick={handleSaveDraft}>
              保存草稿
            </Button>
            <Button type="primary" icon={<EyeOutlined />} onClick={handlePreview}>
              预览并全部创建
            </Button>
          </Space>

          <Text type="secondary" style={{ fontSize: 12 }}>
            选中单元格后：⌘+C 复制  ⌘+V 粘贴  Delete 清空
          </Text>

          {collapsedWithTasks.length > 0 && (
            <Text type="warning" style={{ fontSize: 12 }}>
              已收起的 {collapsedWithTasks.length} 个提示词列中还有 {collapsedTaskCount} 篇配置，点击创建时会照常创建（点列头 + 号可展开核对）
            </Text>
          )}

          <Card size="small" style={{ background: '#f6ffed' }}>
            <Row gutter={16}>
              <Col>统计：共 {stats.totalCities} 个城市，{stats.totalArticles} 篇文章</Col>
              {filteredPromptTypes.map(type => (
                <Col key={type.id}>
                  {type.type}{collapsedTypes[type.id] ? '（已收起）' : ''}：{stats.typeStats[type.id] || 0} 篇
                </Col>
              ))}
            </Row>
          </Card>
        </Space>
      ),
    },
  ];

  if (!hideCreatedTab) {
    tabItems.push({
      key: 'created',
      label: '已创建任务',
      children: <CreatedTasksList />,
    });
  }

  return (
    <>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'create' | 'created')}
        items={tabItems}
      />

      {/* 详细配置弹窗 */}
      <Modal
        title="详细配置"
        open={detailModalVisible}
        onCancel={() => setDetailModalVisible(false)}
        width={800}
        footer={[
          <Button key="close" onClick={() => setDetailModalVisible(false)}>关闭</Button>,
        ]}
      >
        {detailRowId && (
          <DetailConfigPanel
            row={rows.find(r => r.id === detailRowId)!}
            promptTypes={promptTypes}
            managedWebsites={managedWebsites}
            producers={producers}
            defaultActiveType={activePromptType}
            onUpdate={(configs) => updateWebsiteConfig(detailRowId, configs.promptTypeId, configs.websiteConfigs)}
          />
        )}
      </Modal>

      {/* 预览弹窗 */}
      <Modal
        title="确认创建任务"
        open={previewVisible}
        onCancel={() => { if (!creating) setPreviewVisible(false); }}
        onOk={handleCreate}
        confirmLoading={creating || loading}
        okButtonProps={{ disabled: creating || loading }}
        closable={!creating}
        maskClosable={!creating}
        width={900}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {creationProgress && <Alert type="info" showIcon title={`已核对 ${creationProgress.completed}/${creationProgress.total} 个任务；复用先前写入 ${creationProgress.recovered} 条`} />}
          {creationError && <Alert type="error" showIcon title="批量创建中断，可在本页面重试" description={creationError} />}
          <Text>共 {previewCityCount} 个城市，{previewSummary.total} 篇文章，将全部创建</Text>
          <Table
            rowKey="id"
            dataSource={rows.filter(row => row.city && Object.values(row.promptTypeConfigs).some(configs => configs.some(config => config.count > 0)))}
            columns={[
              { title: '城市', dataIndex: 'city', key: 'city' },
              { title: '文章总数', key: 'totalCount', render: (_: unknown, row: BatchTaskRow) => Object.values(row.promptTypeConfigs).flat().reduce((sum, config) => sum + config.count, 0) },
              ...promptTypes.map(type => ({
                title: collapsedTypes[type.id] ? `${type.type}（已收起，仍会创建）` : type.type,
                key: type.id,
                render: (_: any, record: BatchTaskRow) => {
                  const configs = record.promptTypeConfigs[type.id] || [];
                  const count = configs.reduce((s, c) => s + c.count, 0);
                  return count > 0 ? count : '-';
                },
              })),
              { 
                title: '截止日期', 
                dataIndex: 'deadline', 
                key: 'deadline',
                render: (d: dayjs.Dayjs) => d.format('YYYY-MM-DD'),
              },
            ]}
            pagination={false}
            size="small"
          />
          <Title level={5}>网站任务分布</Title>
          <Table rowKey="id" size="small" pagination={false} dataSource={previewSummary.byWebsite} columns={[
            { title: '发布网站', dataIndex: 'id', render: (id: string) => getWebsiteName(id) },
            { title: '文章数', dataIndex: 'count', render: (count: number) => `${count} 篇` },
          ]} />
          <Title level={5}>生成者任务分布</Title>
          <Table rowKey="id" size="small" pagination={false} dataSource={previewSummary.byProducer} columns={[
            { title: '生成者', dataIndex: 'id', render: (id: string) => producers.find(person => person.id === id)?.name || '未分配' },
            { title: '文章数', dataIndex: 'count', render: (count: number) => `${count} 篇` },
          ]} />
        </Space>
      </Modal>
    </>
  );
}

// 详细配置面板
function DetailConfigPanel({
  row,
  promptTypes,
  managedWebsites,
  producers,
  defaultActiveType,
  onUpdate,
}: {
  row: BatchTaskRow;
  promptTypes: { id: string; type: string; content: string; exampleUrl: string; createdAt: string }[];
  managedWebsites: {id: string; name: string; platform: string}[];
  producers: {id: string; name: string; is_active: boolean}[];
  defaultActiveType?: string;
  onUpdate: (configs: { promptTypeId: string; websiteConfigs: WebsiteConfig[] }) => void;
}) {
  const [categoryTab, setCategoryTab] = useState<'original' | 'multi' | 'online'>('original');
  const [activeType, setActiveType] = useState(defaultActiveType || promptTypes[0]?.id);

  // 按分类筛选提示词
  const categorizedTypes = useMemo(() => ({
    original: promptTypes.filter(pt => classifyPromptType(pt.type) === 'original'),
    multi: promptTypes.filter(pt => classifyPromptType(pt.type) === 'multi'),
    online: promptTypes.filter(pt => classifyPromptType(pt.type) === 'online'),
  }), [promptTypes]);

  const currentTypes = categorizedTypes[categoryTab];

  // 切换分类时自动选中第一个提示词
  useEffect(() => {
    if (currentTypes.length > 0 && !currentTypes.find(t => t.id === activeType)) {
      setActiveType(currentTypes[0].id);
    }
  }, [categoryTab, currentTypes, activeType]);

  const addWebsiteConfig = (promptTypeId: string) => {
    const configs = row.promptTypeConfigs[promptTypeId] || [];
    onUpdate({
      promptTypeId,
      websiteConfigs: [...configs, { websiteId: '', count: 1, notes: [], producerId: '' }],
    });
  };

  const updateConfig = (promptTypeId: string, index: number, updates: Partial<WebsiteConfig>) => {
    const configs = [...(row.promptTypeConfigs[promptTypeId] || [])];
    configs[index] = { ...configs[index], ...updates };
    onUpdate({ promptTypeId, websiteConfigs: configs });
  };

  const removeConfig = (promptTypeId: string, index: number) => {
    const configs = (row.promptTypeConfigs[promptTypeId] || []).filter((_, i) => i !== index);
    onUpdate({ promptTypeId, websiteConfigs: configs });
  };

  const updateNote = (promptTypeId: string, configIndex: number, noteIndex: number, value: string) => {
    const configs = [...(row.promptTypeConfigs[promptTypeId] || [])];
    const config = configs[configIndex];
    const newNotes = [...config.notes];
    newNotes[noteIndex] = value;
    configs[configIndex] = { ...config, notes: newNotes };
    onUpdate({ promptTypeId, websiteConfigs: configs });
  };

  return (
    <div>
      <Title level={5}>{row.city} - 详细配置</Title>
      <Text type="secondary">同一网站可以添加多条配置，分别指定生成者和篇数。</Text>
      <Tabs activeKey={categoryTab} onChange={(key) => setCategoryTab(key as 'original' | 'multi' | 'online')} size="small">
        <Tabs.TabPane tab="原本" key="original">
          {currentTypes.length === 0 ? (
            <Empty description="暂无原本类型的提示词" />
          ) : (
            <Tabs activeKey={activeType} onChange={setActiveType}>
              {currentTypes.map(type => (
                <Tabs.TabPane tab={type.type} key={type.id}>
                  <Space direction="vertical" style={{ width: '100%' }}>
                    {(row.promptTypeConfigs[type.id] || []).map((config, idx) => (
                      <Card key={idx} size="small" title={`配置 ${idx + 1}`}>
                        <Space direction="vertical" style={{ width: '100%' }}>
                          <Space>
                            <Select
                              value={config.websiteId || undefined}
                              placeholder="选择网站"
                              style={{ width: 200 }}
                              showSearch
                              filterOption={(input, option) =>
                                String(option?.children ?? '').toLowerCase().includes(input.toLowerCase())
                              }
                              onChange={(value) => updateConfig(type.id, idx, { websiteId: value })}
                            >
                              {managedWebsites.map(w => (
                                <Select.Option key={w.id} value={w.id}>
                                  {w.name} ({w.platform})
                                </Select.Option>
                              ))}
                            </Select>
                            <Select
                              value={config.producerId || undefined}
                              placeholder="选择生成者"
                              style={{ width: 150 }}
                              showSearch
                              optionFilterProp="label"
                              options={producers.filter(person => person.is_active || person.id === config.producerId).map(person => ({ value: person.id, label: `${person.name}${person.is_active ? '' : '（已停用）'}`, disabled: !person.is_active }))}
                              onChange={(value) => updateConfig(type.id, idx, { producerId: value })}
                            />
                            <InputNumber
                              min={1}
                              value={config.count}
                              onChange={(value) => updateConfig(type.id, idx, { count: value || 1 })}
                              style={{ width: 80 }}
                            />
                            <Button danger size="small" onClick={() => removeConfig(type.id, idx)}>
                              删除
                            </Button>
                          </Space>
                          
                          {/* 每篇文章的备注 */}
                          {Array.from({ length: config.count }).map((_, noteIdx) => (
                            <Input
                              key={noteIdx}
                              placeholder={`文章 ${noteIdx + 1} 备注`}
                              value={config.notes[noteIdx] || ''}
                              onChange={(e) => updateNote(type.id, idx, noteIdx, e.target.value)}
                              size="small"
                            />
                          ))}
                        </Space>
                      </Card>
                    ))}
                    <Button type="dashed" block icon={<PlusOutlined />} onClick={() => addWebsiteConfig(type.id)}>
                      添加网站配置
                    </Button>
                  </Space>
                </Tabs.TabPane>
              ))}
            </Tabs>
          )}
        </Tabs.TabPane>
        <Tabs.TabPane tab="多特点" key="multi">
          {currentTypes.length === 0 ? (
            <Empty description="暂无多特点类型的提示词" />
          ) : (
            <Tabs activeKey={activeType} onChange={setActiveType}>
              {currentTypes.map(type => (
                <Tabs.TabPane tab={type.type} key={type.id}>
                  <Space direction="vertical" style={{ width: '100%' }}>
                    {(row.promptTypeConfigs[type.id] || []).map((config, idx) => (
                      <Card key={idx} size="small" title={`配置 ${idx + 1}`}>
                        <Space direction="vertical" style={{ width: '100%' }}>
                          <Space>
                            <Select
                              value={config.websiteId || undefined}
                              placeholder="选择网站"
                              style={{ width: 200 }}
                              showSearch
                              filterOption={(input, option) =>
                                String(option?.children ?? '').toLowerCase().includes(input.toLowerCase())
                              }
                              onChange={(value) => updateConfig(type.id, idx, { websiteId: value })}
                            >
                              {managedWebsites.map(w => (
                                <Select.Option key={w.id} value={w.id}>
                                  {w.name} ({w.platform})
                                </Select.Option>
                              ))}
                            </Select>
                            <Select
                              value={config.producerId || undefined}
                              placeholder="选择生成者"
                              style={{ width: 150 }}
                              showSearch
                              optionFilterProp="label"
                              options={producers.filter(person => person.is_active || person.id === config.producerId).map(person => ({ value: person.id, label: `${person.name}${person.is_active ? '' : '（已停用）'}`, disabled: !person.is_active }))}
                              onChange={(value) => updateConfig(type.id, idx, { producerId: value })}
                            />
                            <InputNumber
                              min={1}
                              value={config.count}
                              onChange={(value) => updateConfig(type.id, idx, { count: value || 1 })}
                              style={{ width: 80 }}
                            />
                            <Button danger size="small" onClick={() => removeConfig(type.id, idx)}>
                              删除
                            </Button>
                          </Space>
                          
                          {Array.from({ length: config.count }).map((_, noteIdx) => (
                            <Input
                              key={noteIdx}
                              placeholder={`文章 ${noteIdx + 1} 备注`}
                              value={config.notes[noteIdx] || ''}
                              onChange={(e) => updateNote(type.id, idx, noteIdx, e.target.value)}
                              size="small"
                            />
                          ))}
                        </Space>
                      </Card>
                    ))}
                    <Button type="dashed" block icon={<PlusOutlined />} onClick={() => addWebsiteConfig(type.id)}>
                      添加网站配置
                    </Button>
                  </Space>
                </Tabs.TabPane>
              ))}
            </Tabs>
          )}
        </Tabs.TabPane>
        <Tabs.TabPane tab="在线" key="online">
          {currentTypes.length === 0 ? (
            <Empty description="暂无在线类型的提示词" />
          ) : (
            <Tabs activeKey={activeType} onChange={setActiveType}>
              {currentTypes.map(type => (
                <Tabs.TabPane tab={type.type} key={type.id}>
                  <Space direction="vertical" style={{ width: '100%' }}>
                    {(row.promptTypeConfigs[type.id] || []).map((config, idx) => (
                      <Card key={idx} size="small" title={`配置 ${idx + 1}`}>
                        <Space direction="vertical" style={{ width: '100%' }}>
                          <Space>
                            <Select
                              value={config.websiteId || undefined}
                              placeholder="选择网站"
                              style={{ width: 200 }}
                              showSearch
                              filterOption={(input, option) =>
                                String(option?.children ?? '').toLowerCase().includes(input.toLowerCase())
                              }
                              onChange={(value) => updateConfig(type.id, idx, { websiteId: value })}
                            >
                              {managedWebsites.map(w => (
                                <Select.Option key={w.id} value={w.id}>
                                  {w.name} ({w.platform})
                                </Select.Option>
                              ))}
                            </Select>
                            <Select
                              value={config.producerId || undefined}
                              placeholder="选择生成者"
                              style={{ width: 150 }}
                              showSearch
                              optionFilterProp="label"
                              options={producers.filter(person => person.is_active || person.id === config.producerId).map(person => ({ value: person.id, label: `${person.name}${person.is_active ? '' : '（已停用）'}`, disabled: !person.is_active }))}
                              onChange={(value) => updateConfig(type.id, idx, { producerId: value })}
                            />
                            <InputNumber
                              min={1}
                              value={config.count}
                              onChange={(value) => updateConfig(type.id, idx, { count: value || 1 })}
                              style={{ width: 80 }}
                            />
                            <Button danger size="small" onClick={() => removeConfig(type.id, idx)}>
                              删除
                            </Button>
                          </Space>
                          
                          {Array.from({ length: config.count }).map((_, noteIdx) => (
                            <Input
                              key={noteIdx}
                              placeholder={`文章 ${noteIdx + 1} 备注`}
                              value={config.notes[noteIdx] || ''}
                              onChange={(e) => updateNote(type.id, idx, noteIdx, e.target.value)}
                              size="small"
                            />
                          ))}
                        </Space>
                      </Card>
                    ))}
                    <Button type="dashed" block icon={<PlusOutlined />} onClick={() => addWebsiteConfig(type.id)}>
                      添加网站配置
                    </Button>
                  </Space>
                </Tabs.TabPane>
              ))}
            </Tabs>
          )}
        </Tabs.TabPane>
      </Tabs>
    </div>
  );
}

// 进度条组件
function ProgressBar({ percent, color, icon, label, onClick }: { percent: number; color: string; icon: string; label: string; onClick?: () => void }) {
  return (
    <div style={{ cursor: onClick ? 'pointer' : 'default', marginBottom: 4 }} onClick={onClick}>
      <Space size="small">
        <span style={{ fontSize: 14 }}>{icon}</span>
        <div style={{ width: 120, background: '#f0f0f0', borderRadius: 4, height: 16, overflow: 'hidden' }}>
          <div style={{ width: `${percent}%`, background: color, height: '100%', transition: 'width 0.3s' }} />
        </div>
        <Text style={{ fontSize: 12, width: 40 }}>{percent}%</Text>
      </Space>
    </div>
  );
}

// 文章编辑弹窗
function ArticleEditModal({
  visible,
  article,
  onCancel,
  onSave,
  managedWebsites,
}: {
  visible: boolean;
  article: Article | null;
  onCancel: () => void;
  onSave: (values: { website: string; notes: string }) => void;
  managedWebsites: { id: string; name: string; platform: string }[];
}) {
  const [form] = Form.useForm();

  // 当 article 变化时，重置表单值
  useEffect(() => {
    if (article && visible) {
      console.log('ArticleEditModal - article data:', article);
      console.log('ArticleEditModal - website:', article.website);
      console.log('ArticleEditModal - notes:', article.notes);
      form.setFieldsValue({
        website: article.website || undefined,
        notes: article.notes || '',
      });
    }
  }, [article, visible, form]);

  return (
    <Modal
      title="编辑文章"
      open={visible}
      onCancel={onCancel}
      footer={null}
      width={500}
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={onSave}
      >
        <Form.Item
          name="website"
          label="发布网站"
        >
          <Select
            placeholder="选择发布网站"
            allowClear
            showSearch
            filterOption={(input, option) =>
              String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())
            }
            options={managedWebsites.map(w => ({
              label: `${w.name} (${w.platform})`,
              value: w.id,
            }))}
          />
        </Form.Item>

        <Form.Item
          name="notes"
          label="备注"
        >
          <Input.TextArea
            placeholder="输入备注信息"
            rows={3}
          />
        </Form.Item>

        <Form.Item>
          <Space>
            <Button type="primary" htmlType="submit">
              保存
            </Button>
            <Button onClick={onCancel}>
              取消
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </Modal>
  );
}

// 文章详情弹窗
function ArticleDetailModal({ 
  visible, 
  onCancel, 
  articles, 
  title,
  onDelete,
  onEdit,
  managedWebsites,
}: { 
  visible: boolean; 
  onCancel: () => void; 
  articles: Article[]; 
  title: string;
  onDelete: (article: Article) => void;
  onEdit: (article: Article) => void;
  managedWebsites?: { id: string; name: string; platform: string }[];
}) {
  const getWebsiteLabel = (websiteId: string) => {
    if (!managedWebsites) return websiteId || '未设置';
    const site = managedWebsites.find(w => w.id === websiteId);
    return site ? `${site.name} (${site.platform})` : (websiteId || '未设置');
  };

  const columns = [
    { title: 'ID', dataIndex: 'id', key: 'id', width: 80, render: (id: string) => id.slice(0, 8) + '...' },
    { title: '内容预览', dataIndex: 'content', key: 'content', render: (content: string) => content?.slice(0, 50) + '...' || '无内容' },
    { 
      title: '发布网站', 
      dataIndex: 'website', 
      key: 'website',
      width: 160,
      render: (website: string) => (
        <Tag color={website ? 'blue' : 'default'}>
          {getWebsiteLabel(website)}
        </Tag>
      ),
    },
    { title: '状态', dataIndex: 'status', key: 'status', width: 80, render: (s: string) => s === 'published' ? '已发布' : s === 'ready' ? '待发布' : '草稿' },
    {
      title: '操作',
      key: 'action',
      width: 120,
      render: (_: any, record: Article) => (
        <Space size="small">
          <Button type="link" size="small" onClick={() => onEdit(record)}>编辑</Button>
          <Popconfirm title="确定删除?" onConfirm={() => onDelete(record)}>
            <Button type="link" danger size="small">删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Modal title={title} open={visible} onCancel={onCancel} footer={null} width={800}>
      <Table dataSource={articles} columns={columns} rowKey="id" size="small" pagination={{ pageSize: 10 }} />
    </Modal>
  );
}

// 已创建任务列表
function CreatedTasksList({ onTasksUpdated }: { onTasksUpdated?: () => void }) {
  const { tasks, loading, error, refreshTasks, deleteTask } = useTasks();
  const [selectedDate, setSelectedDate] = useState<dayjs.Dayjs>(dayjs());
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [detailModal, setDetailModal] = useState<{ visible: boolean; articles: Article[]; title: string }>({ visible: false, articles: [], title: '' });
  const [editModal, setEditModal] = useState<{ visible: boolean; record: any; tasks: any[] }>({ visible: false, record: null, tasks: [] });
  const [articleEditModal, setArticleEditModal] = useState<{ visible: boolean; article: Article | null }>({ visible: false, article: null });
  // 状态筛选：all(全部) | draft(未生成) | ready(待发布) | published(已完成)
  const [statusFilter, setStatusFilter] = useState<string>('all');
  // 网站筛选
  const [websiteFilter, setWebsiteFilter] = useState<string>('all');
  // 提示词类型筛选
  const [promptTypeFilter, setPromptTypeFilter] = useState<string>('all');
  const [websiteNameSearch, setWebsiteNameSearch] = useState('');
  const [citySearch, setCitySearch] = useState('');
  const [noteSearch, setNoteSearch] = useState('');
  // 批量修改网站弹窗
  const [batchWebsiteModalVisible, setBatchWebsiteModalVisible] = useState(false);
  const [batchNewWebsite, setBatchNewWebsite] = useState<string>('');
  // 批量修改提示词类型弹窗
  const [batchPromptTypeModalVisible, setBatchPromptTypeModalVisible] = useState(false);
  const [batchNewPromptType, setBatchNewPromptType] = useState<string>('');
  const [batchDeadlineModalVisible, setBatchDeadlineModalVisible] = useState(false);
  const [batchNewDeadline, setBatchNewDeadline] = useState<dayjs.Dayjs | null>(null);
  const [batchDeadlineTargetIds, setBatchDeadlineTargetIds] = useState<string[]>([]);
  const [batchDeadlineSkippedIds, setBatchDeadlineSkippedIds] = useState<string[]>([]);
  const [batchDeadlineFailures, setBatchDeadlineFailures] = useState<DeadlineUpdateFailure[]>([]);
  const [batchDeadlineUpdatedCount, setBatchDeadlineUpdatedCount] = useState(0);
  const [batchDeadlineSaving, setBatchDeadlineSaving] = useState(false);
  const [producerEditGroup, setProducerEditGroup] = useState<{ title: string; articles: Article[] } | null>(null);
  const [producerSelectedIds, setProducerSelectedIds] = useState<React.Key[]>([]);
  const [producerTargetId, setProducerTargetId] = useState<string>();
  const [producerSaving, setProducerSaving] = useState(false);
  const [producerFailures, setProducerFailures] = useState<ProducerAssignmentFailure[]>([]);
  const { websites: managedWebsites, error: websitesError, refreshWebsites } = useWebsites();
  const websiteNames = useMemo(() => new Map(managedWebsites.map(site => [site.id, site.name])), [managedWebsites]);
  const promptTypes = usePromptTypes();
  const { producers, loading: producersLoading, error: producersError } = useContentProducers();

  // 如果有错误，显示错误信息
  if (error) {
    return (
      <Empty
        description={
          <Space direction="vertical" size="small">
            <Text type="danger">加载失败: {error}</Text>
            <Button onClick={refreshTasks} size="small">重试</Button>
          </Space>
        }
      />
    );
  }

  // 过滤任务（按日期）
  const filteredTasks = useMemo(() => {
    return tasks.filter(task => {
      const taskDate = dayjs(task.deadline);
      return taskDate.format('YYYY-MM-DD') === selectedDate.format('YYYY-MM-DD');
    });
  }, [tasks, selectedDate]);

  // 按城市和提示词类型分组统计；所有筛选都落在文章上，再汇总可见文章。
  const groupedStats = useMemo(() => {
    const groups: Record<string, { 
      city: string; 
      promptType: string; 
      total: number;
      draft: number;
      ready: number;
      published: number;
      articles: Article[];
    }> = {};
    
    filteredTasks.forEach(task => {
      // 提示词类型是任务级别筛选
      const promptTypeMatch = promptTypeFilter === 'all' || task.prompt_type === promptTypeFilter;
      if (!promptTypeMatch) return;

      const key = `${task.city}-${task.prompt_type}`;
      if (!groups[key]) {
        groups[key] = {
          city: task.city,
          promptType: task.prompt_type,
          total: 0,
          draft: 0,
          ready: 0,
          published: 0,
          articles: [],
        };
      }
      
      // 统计文章状态（应用筛选）
      const taskArticles = task.articles || [];
      taskArticles.forEach(article => {
        const statusMatch = statusFilter === 'all' || article.status === statusFilter;
        const websiteMatch = websiteFilter === 'all' || article.website === websiteFilter;
        const searchMatch = matchesCreatedTaskArticleSearch(task, article, websiteNames, {
          websiteName: websiteNameSearch, city: citySearch, note: noteSearch,
        });
        
        if (!statusMatch || !websiteMatch || !searchMatch) return;

        groups[key].articles.push(article);
        
        groups[key].total++;
        if (article.status === 'published') {
          groups[key].published++;
        } else if (article.status === 'ready') {
          groups[key].ready++;
        } else {
          groups[key].draft++;
        }
      });
    });
    
    return Object.values(groups).filter(g => g.total > 0);
  }, [filteredTasks, statusFilter, websiteFilter, promptTypeFilter, websiteNames, websiteNameSearch, citySearch, noteSearch]);

  const selectedVisibleTaskIds = useMemo(() => {
    const selected = new Set(selectedRowKeys.map(String));
    return [...new Set(groupedStats
      .filter(group => selected.has(`${group.city}-${group.promptType}`))
      .flatMap(visibleCreatedTaskIds))];
  }, [groupedStats, selectedRowKeys]);

  // 从当前日期的任务文章中动态提取已有的网站选项
  const availableWebsiteOptions = useMemo(() => {
    const websiteIds = new Set<string>();
    filteredTasks.forEach(task => {
      (task.articles || []).forEach(article => {
        if (article.website) websiteIds.add(article.website);
      });
    });
    // 按 managedWebsites 排序显示名称
    return Array.from(websiteIds).map(id => {
      const site = managedWebsites.find(w => w.id === id);
      return {
        value: id,
        label: site ? `${site.name} (${site.platform})` : id,
      };
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh'));
  }, [filteredTasks, managedWebsites]);

  // 从当前日期的任务中动态提取已有的提示词类型选项
  const availablePromptTypeOptions = useMemo(() => {
    const typeIds = new Set<string>();
    filteredTasks.forEach(task => {
      if (task.prompt_type) typeIds.add(task.prompt_type);
    });
    return Array.from(typeIds).map(id => {
      const pt = promptTypes.find(t => t.id === id);
      return { value: id, label: pt?.type || id };
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh'));
  }, [filteredTasks, promptTypes]);

  // 获取提示词类型名称
  const getPromptTypeName = (id: string) => {
    const type = promptTypes.find(t => t.id === id);
    return type?.type || id;
  };

  // 打开文章详情
  const openArticleDetail = (record: any, type: 'draft' | 'ready' | 'published') => {
    const filtered = record.articles.filter((a: Article) => {
      if (type === 'draft') return a.status === 'draft';
      if (type === 'ready') return a.status === 'ready';
      return a.status === 'published';
    });
    
    const titles = { draft: '生产中的文章', ready: '待发布的文章', published: '已完成的文章' };
    setDetailModal({ visible: true, articles: filtered, title: `${record.city} - ${titles[type]}` });
  };

  // 同步任务的 websites 字段：从该任务所有文章的 website 收集去重列表
  const syncTaskWebsites = async (taskId: string) => {
    try {
      const { data: articles, error } = await supabase
        .from('articles')
        .select('website')
        .eq('task_id', taskId);
      
      if (error) {
        console.error('[syncTaskWebsites] 查询文章失败:', error);
        return;
      }

      // 收集所有非空 website 并去重
      const uniqueWebsites = [...new Set(
        (articles || [])
          .map((a: any) => a.website)
          .filter((w: string | null) => w)
      )];

      await supabase
        .from('tasks')
        .update({ 
          websites: uniqueWebsites,
          updated_at: new Date().toISOString(),
        })
        .eq('id', taskId);
    } catch (err) {
      console.error('[syncTaskWebsites] 同步失败:', err);
    }
  };

  // 处理文章删除
  const handleDeleteArticle = async (article: Article) => {
    try {
      const { error } = await supabase.from('articles').delete().eq('id', article.id);
      if (error) throw error;
      message.success('删除成功');
      refreshTasks();
      setDetailModal(prev => ({ ...prev, articles: prev.articles.filter(a => a.id !== article.id) }));
    } catch {
      message.error('删除失败');
    }
  };

  // 处理文章编辑
  const handleEditArticle = (article: Article) => {
    setArticleEditModal({ visible: true, article });
  };

  // 保存文章编辑
  const handleSaveArticleEdit = async (values: { website: string; notes: string }) => {
    if (!articleEditModal.article) return;
    
    try {
      const article = articleEditModal.article;
      
      // 更新文章（保留原字段）
      const { error: articleError } = await supabase
        .from('articles')
        .update({
          website: values.website || null,
          notes: values.notes || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', article.id);

      if (articleError) throw articleError;

      // 同步任务级网站字段（从所有文章收集去重列表）
      if (article.task_id) {
        await syncTaskWebsites(article.task_id);
        // 同时更新写作建议
        await supabase
          .from('tasks')
          .update({
            writing_suggestions: values.notes || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', article.task_id);
      }

      message.success('修改成功');
      setArticleEditModal({ visible: false, article: null });
      refreshTasks();
      // 更新详情弹窗中的文章数据
      setDetailModal(prev => ({
        ...prev,
        articles: prev.articles.map(a =>
          a.id === articleEditModal.article!.id
            ? { ...a, website: values.website || null, notes: values.notes || null }
            : a
        ),
      }));
    } catch (err) {
      message.error('修改失败');
    }
  };

  // 处理任务编辑
  const handleEditTask = (record: any, tasksToEdit: any[]) => {
    setEditModal({ visible: true, record, tasks: tasksToEdit });
  };

  // 保存任务编辑
  const handleSaveEdit = async (values: any) => {
    try {
      for (const task of editModal.tasks) {
        const { error } = await supabase
          .from('tasks')
          .update({
            websites: values.websites,
            prompt_type: values.prompt_type,
            writing_suggestions: values.writing_suggestions,
          })
          .eq('id', task.id);
        
        if (error) throw error;
      }
      
      message.success('修改成功');
      setEditModal({ visible: false, record: null, tasks: [] });
      refreshTasks();
    } catch (err) {
      message.error('修改失败');
    }
  };

  // 处理批量删除
  const handleBatchDelete = async () => {
    if (!selectedVisibleTaskIds.length) {
      message.warning('请先选择要删除的任务');
      return;
    }
    
    try {
      for (const taskId of selectedVisibleTaskIds) {
        await deleteTask(taskId);
      }
      
      message.success('批量删除成功');
      setSelectedRowKeys([]);
      refreshTasks();
    } catch (err) {
      message.error('批量删除失败');
    }
  };

  // 处理批量修改网站
  const handleBatchUpdateWebsite = async () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先选择要修改的任务');
      return;
    }
    if (!batchNewWebsite) {
      message.warning('请选择新网站');
      return;
    }

    try {
      let updatedCount = 0;
      const affectedTaskIds = new Set<string>();

      for (const key of selectedRowKeys) {
        const record = groupedStats.find(g => `${g.city}-${g.promptType}` === key);
        if (!record || !record.articles.length) continue;

        // 直接从当前筛选后的可见文章中更新，不触碰不可见的文章/任务
        for (const article of record.articles) {
          if (!article.task_id) continue;
          
          const { error } = await supabase
            .from('articles')
            .update({ 
              website: batchNewWebsite, 
              updated_at: new Date().toISOString() 
            })
            .eq('id', article.id);
          
          if (!error) {
            updatedCount++;
            affectedTaskIds.add(article.task_id);
          }
        }
      }

      // 同步所有受影响任务的 websites 字段
      for (const taskId of affectedTaskIds) {
        await syncTaskWebsites(taskId);
      }

      message.success(`成功更新 ${updatedCount} 篇文章的发布网站`);
      setBatchWebsiteModalVisible(false);
      setBatchNewWebsite('');
      setSelectedRowKeys([]);
      refreshTasks();
    } catch (err) {
      message.error('批量更新失败');
    }
  };

  // 处理批量修改提示词类型
  const handleBatchUpdatePromptType = async () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先选择要修改的任务');
      return;
    }
    if (!batchNewPromptType) {
      message.warning('请选择新提示词类型');
      return;
    }

    try {
      let updatedCount = 0;

      for (const key of selectedRowKeys) {
        const record = groupedStats.find(g => `${g.city}-${g.promptType}` === key);
        if (!record || !record.articles.length) continue;

        // 核心：直接从当前筛选后的可见文章中提取涉及的 taskId
        // record.articles 已经经过了 statusFilter + websiteFilter + promptTypeFilter 过滤
        // 只有真正在表格中展示的文章对应的任务才会被更新
        const visibleTaskIds = new Set(
          record.articles
            .map((a: Article) => a.task_id)
            .filter((id): id is string => !!id)
        );

        for (const taskId of visibleTaskIds) {
          const { error } = await supabase
            .from('tasks')
            .update({ 
              prompt_type: batchNewPromptType, 
              updated_at: new Date().toISOString(), 
            })
            .eq('id', taskId);
          
          if (!error) updatedCount++;
        }
      }

      message.success(`成功更新 ${updatedCount} 个任务的提示词类型`);
      setBatchPromptTypeModalVisible(false);
      setBatchNewPromptType('');
      setSelectedRowKeys([]);
      refreshTasks();
    } catch (err) {
      message.error('批量更新失败');
    }
  };

  const openBatchDeadline = () => {
    const { targetIds, skippedCompletedIds, missingIds } = deadlineTargetsForGroups(groupedStats, selectedRowKeys, filteredTasks);
    if (missingIds.length) {
      message.error(`${missingIds.length} 个任务未能在当前列表中找到，请刷新后再试`);
      return;
    }
    if (!targetIds.length) {
      message.info(skippedCompletedIds.length ? `选中的 ${skippedCompletedIds.length} 个任务均已发布完成，截止日期不会修改` : '当前筛选中没有可修改的任务');
      return;
    }
    setBatchDeadlineTargetIds(targetIds);
    setBatchDeadlineSkippedIds(skippedCompletedIds);
    setBatchDeadlineFailures([]);
    setBatchDeadlineUpdatedCount(0);
    setBatchNewDeadline(null);
    setBatchDeadlineModalVisible(true);
  };

  const handleBatchUpdateDeadline = async () => {
    if (!batchNewDeadline?.isValid()) { message.warning('请选择新的截止日期'); return; }
    const nextDeadline = batchNewDeadline.format('YYYY-MM-DD');
    const expectedDeadline = selectedDate.format('YYYY-MM-DD');
    if (nextDeadline === expectedDeadline) { message.warning('新截止日期与当前日期相同'); return; }
    if (!batchDeadlineTargetIds.length) { message.warning('本次没有待修改的任务，请重新选择'); return; }

    setBatchDeadlineSaving(true);
    try {
      const result = await updateTaskDeadlines(batchDeadlineTargetIds, nextDeadline, (taskId, deadline) =>
        updateTaskDeadlineIfIncomplete(taskId, expectedDeadline, deadline));
      const skippedIds = [...new Set([...batchDeadlineSkippedIds, ...result.skippedCompletedIds])];
      const totalUpdated = batchDeadlineUpdatedCount + result.updatedIds.length;
      setBatchDeadlineSkippedIds(skippedIds);
      setBatchDeadlineUpdatedCount(totalUpdated);
      await refreshTasks();
      if (result.updatedIds.length) onTasksUpdated?.();

      if (result.failures.length) {
        setBatchDeadlineFailures(result.failures);
        setBatchDeadlineTargetIds(result.failures.map(item => item.taskId));
        message.warning(`已修改 ${totalUpdated} 个任务；${skippedIds.length} 个已发布完成任务跳过；${result.failures.length} 个失败，可在弹窗中重试`);
      } else {
        message.success(`已修改 ${totalUpdated} 个任务的截止日期；${skippedIds.length} 个已发布完成任务跳过`);
        setBatchDeadlineModalVisible(false);
        setBatchDeadlineTargetIds([]);
        setBatchDeadlineFailures([]);
        setSelectedRowKeys([]);
        if (totalUpdated) setSelectedDate(batchNewDeadline);
      }
    } catch (cause) {
      const errorText = cause instanceof Error ? cause.message : String(cause);
      setBatchDeadlineFailures([{ taskId: '批次', error: errorText }]);
      message.error(`批量修改截止日期失败：${errorText}`);
    } finally { setBatchDeadlineSaving(false); }
  };

  const openProducerEdit = (record: { city: string; promptType: string; articles: Article[] }) => {
    const eligible = record.articles.filter(isBlankDraftArticle);
    if (!eligible.length) {
      message.info('当前筛选下没有未生成且正文空白的文章');
      return;
    }
    setProducerEditGroup({ title: `${record.city} · ${getPromptTypeName(record.promptType)}`, articles: eligible });
    setProducerSelectedIds([]);
    setProducerTargetId(undefined);
    setProducerFailures([]);
  };

  const saveProducerEdit = async () => {
    if (!producerEditGroup || !producerSelectedIds.length) { message.warning('请先勾选文章'); return; }
    if (!producerTargetId) { message.warning('请选择新的生成者'); return; }
    if (producersError) { message.error(producersError); return; }
    const ids = producerSelectedIds.map(String).filter(id => producerEditGroup.articles.some(article => article.id === id));
    if (!ids.length) { message.warning('所选文章已不在当前列表，请重新选择'); return; }
    setProducerSaving(true);
    try {
      await requireActiveProducer(producerTargetId);
      const originalById = new Map(producerEditGroup.articles.map(article => [article.id, article.content_producer_id ?? null]));
      const result = await updateArticleProducerAssignments(ids, producerTargetId, (id, targetId) =>
        reassignBlankDraftArticle(id, targetId, originalById.get(id) ?? null));
      setProducerFailures(result.failures);
      if (result.updatedIds.length || result.skippedIds.length) {
        await refreshTasks();
      }
      if (result.updatedIds.length) onTasksUpdated?.();
      const remaining = new Set(result.failures.map(failure => failure.articleId));
      setProducerEditGroup(previous => previous && ({ ...previous, articles: previous.articles.filter(article => !ids.includes(article.id) || remaining.has(article.id)) }));
      setProducerSelectedIds(result.failures.map(failure => failure.articleId));
      if (result.failures.length) {
        message.warning(`已修改 ${result.updatedIds.length} 篇；${result.skippedIds.length} 篇内容、状态或归属已变化而跳过；${result.failures.length} 篇失败，可重试`);
      } else {
        setProducerEditGroup(null);
        message.success(`已修改 ${result.updatedIds.length} 篇文章的生成者${result.skippedIds.length ? `；${result.skippedIds.length} 篇已变化，未修改` : ''}`);
      }
    } catch (cause) {
      message.error(`修改生成者失败：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally { setProducerSaving(false); }
  };

  // CreatedTasksList 表格列定义
  const columns = [
    {
      title: '城市',
      dataIndex: 'city',
      key: 'city',
      width: 100,
    },
    {
      title: '文章数量',
      dataIndex: 'total',
      key: 'total',
      width: 80,
    },
    {
      title: '提示词类型',
      dataIndex: 'promptType',
      key: 'promptType',
      width: 120,
      render: (id: string) => getPromptTypeName(id),
    },
    {
      title: '进度分布',
      key: 'progress',
      width: 280,
      render: (_: any, record: any) => (
        <div>
          <ProgressBar 
            percent={record.total > 0 ? Math.round((record.draft + record.ready + record.published) / record.total * 100) : 0}
            color="#1890ff"
            icon="📝"
            label="生产"
            onClick={() => openArticleDetail(record, 'draft')}
          />
          <ProgressBar 
            percent={record.total > 0 ? Math.round((record.ready + record.published) / record.total * 100) : 0}
            color="#fa8c16"
            icon="🚀"
            label="发布"
            onClick={() => openArticleDetail(record, 'ready')}
          />
          <ProgressBar 
            percent={record.total > 0 ? Math.round(record.published / record.total * 100) : 0}
            color="#52c41a"
            icon="✅"
            label="完成"
            onClick={() => openArticleDetail(record, 'published')}
          />
        </div>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 170,
      render: (_: any, record: any) => {
        const visibleTaskIds = visibleCreatedTaskIds(record);
        
        return (
          <Space size="small">
            <Button type="link" size="small" disabled={!record.articles.some(isBlankDraftArticle)} onClick={() => openProducerEdit(record)}>
              修改生成者
            </Button>
            <Popconfirm
              title="确定删除?"
              description={`删除 ${record.city} 当前筛选命中的 ${visibleTaskIds.length} 个任务及其全部文章`}
              onConfirm={async () => {
                for (const taskId of visibleTaskIds) {
                  await deleteTask(taskId);
                }
                message.success('删除成功');
                refreshTasks();
              }}
              okText="确定"
              cancelText="取消"
            >
              <Button type="link" danger size="small">删除</Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  // 行选择配置
  const rowSelection = {
    selectedRowKeys,
    onChange: (newSelectedRowKeys: React.Key[]) => {
      setSelectedRowKeys(newSelectedRowKeys);
    },
  };

  // 统计
  const stats = useMemo(() => {
    const total = groupedStats.reduce((sum, g) => sum + g.total, 0);
    const draft = groupedStats.reduce((sum, g) => sum + g.draft, 0);
    const ready = groupedStats.reduce((sum, g) => sum + g.ready, 0);
    const published = groupedStats.reduce((sum, g) => sum + g.published, 0);
    return { total, draft, ready, published };
  }, [groupedStats]);

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      {websitesError && (
        <Alert
          type="error"
          showIcon
          title={`网站列表加载失败：${websitesError}`}
          action={<Button size="small" onClick={refreshWebsites}>重试</Button>}
        />
      )}
      <Space wrap>
        <DatePicker
          value={selectedDate}
          onChange={(date) => { if (date) { setSelectedDate(date); setSelectedRowKeys([]); } }}
          format="YYYY-MM-DD"
        />
        <Select
          value={statusFilter}
          onChange={(v) => { setStatusFilter(v); setSelectedRowKeys([]); }}
          style={{ width: 120 }}
          size="middle"
        >
          <Select.Option value="all">全部状态</Select.Option>
          <Select.Option value="draft">未生成</Select.Option>
          <Select.Option value="ready">待发布</Select.Option>
          <Select.Option value="published">已完成</Select.Option>
        </Select>
        <Select
          value={websiteFilter}
          onChange={(v) => { setWebsiteFilter(v || 'all'); setSelectedRowKeys([]); }}
          style={{ width: 200 }}
          size="middle"
          allowClear
          placeholder="筛选网站"
        >
          <Select.Option value="all">全部网站</Select.Option>
          {availableWebsiteOptions.map(opt => (
            <Select.Option key={opt.value} value={opt.value}>
              {opt.label}
            </Select.Option>
          ))}
        </Select>
        <Select
          value={promptTypeFilter}
          onChange={(v) => { setPromptTypeFilter(v || 'all'); setSelectedRowKeys([]); }}
          style={{ width: 200 }}
          size="middle"
          allowClear
          placeholder="筛选提示词类型"
        >
          <Select.Option value="all">全部提示词类型</Select.Option>
          {availablePromptTypeOptions.map(opt => (
            <Select.Option key={opt.value} value={opt.value}>
              {opt.label}
            </Select.Option>
          ))}
        </Select>
        <Input
          value={websiteNameSearch}
          onChange={event => { setWebsiteNameSearch(event.target.value); setSelectedRowKeys([]); }}
          placeholder="搜索网站名称"
          prefix={<SearchOutlined />}
          allowClear
          style={{ width: 180 }}
        />
        <Input
          value={citySearch}
          onChange={event => { setCitySearch(event.target.value); setSelectedRowKeys([]); }}
          placeholder="搜索城市"
          prefix={<SearchOutlined />}
          allowClear
          style={{ width: 150 }}
        />
        <Input
          value={noteSearch}
          onChange={event => { setNoteSearch(event.target.value); setSelectedRowKeys([]); }}
          placeholder="搜索备注"
          prefix={<SearchOutlined />}
          allowClear
          style={{ width: 180 }}
        />
        <Button icon={<FilterOutlined />} onClick={refreshTasks}>刷新</Button>
        <Button 
          type="primary" 
          disabled={selectedRowKeys.length === 0}
          onClick={() => setBatchWebsiteModalVisible(true)}
        >
          批量修改网站
        </Button>
        <Button 
          type="primary"
          disabled={selectedRowKeys.length === 0}
          onClick={() => setBatchPromptTypeModalVisible(true)}
        >
          批量修改提示词类型
        </Button>
        <Button
          type="primary"
          disabled={selectedRowKeys.length === 0 || batchDeadlineSaving}
          onClick={openBatchDeadline}
        >
          批量修改截止日期
        </Button>
        <Popconfirm
          title="确定批量删除?"
          description={`删除当前筛选命中的 ${selectedVisibleTaskIds.length} 个任务及其全部文章`}
          onConfirm={handleBatchDelete}
          okText="确定"
          cancelText="取消"
          disabled={selectedRowKeys.length === 0}
        >
          <Button danger disabled={selectedRowKeys.length === 0}>
            批量删除
          </Button>
        </Popconfirm>
      </Space>

      <Table
        rowSelection={rowSelection}
        dataSource={groupedStats}
        columns={columns}
        pagination={false}
        size="small"
        loading={loading}
        rowKey={(record) => `${record.city}-${record.promptType}`}
      />

      <Card size="small" style={{ background: '#f6ffed' }}>
        <Row gutter={16}>
          <Col>共 {groupedStats.length} 个分组，{stats.total} 篇文章</Col>
          <Col style={{ color: '#999' }}>📝 生产中: {stats.draft}</Col>
          <Col style={{ color: '#fa8c16' }}>🚀 待发布: {stats.ready}</Col>
          <Col style={{ color: '#52c41a' }}>✅ 已完成: {stats.published}</Col>
        </Row>
      </Card>

      <ArticleDetailModal
        visible={detailModal.visible}
        onCancel={() => setDetailModal(prev => ({ ...prev, visible: false }))}
        articles={detailModal.articles}
        title={detailModal.title}
        onDelete={handleDeleteArticle}
        onEdit={handleEditArticle}
        managedWebsites={managedWebsites}
      />

      <Modal
        title={`逐篇修改生成者 · ${producerEditGroup?.title || ''}`}
        open={!!producerEditGroup}
        onCancel={() => { if (!producerSaving) setProducerEditGroup(null); }}
        onOk={saveProducerEdit}
        okText={producerFailures.length ? '重试失败文章' : '确认修改'}
        okButtonProps={{ loading: producerSaving, disabled: !producerSelectedIds.length || !producerTargetId || !!producersError }}
        cancelButtonProps={{ disabled: producerSaving }}
        width={850}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Text type="secondary">仅列出当前筛选下处于未生成且正文空白的文章。逐篇勾选后修改生成者；正文或状态在保存前发生变化的文章会跳过。</Text>
          {producersError && <Alert type="error" showIcon title={producersError} />}
          {producerFailures.length > 0 && <Alert type="error" showIcon title={`${producerFailures.length} 篇修改失败`} description={producerFailures.map(item => <div key={item.articleId}>{item.articleId.slice(0, 8)}：{item.error}</div>)} />}
          <Select
            placeholder="选择新的生成者"
            value={producerTargetId}
            onChange={setProducerTargetId}
            loading={producersLoading}
            disabled={producerSaving || !!producersError}
            showSearch
            optionFilterProp="label"
            style={{ width: 240 }}
            options={producers.filter(person => person.is_active).map(person => ({ value: person.id, label: person.name }))}
          />
          <Table
            size="small"
            rowKey="id"
            pagination={{ pageSize: 10 }}
            dataSource={producerEditGroup?.articles || []}
            rowSelection={{ selectedRowKeys: producerSelectedIds, onChange: setProducerSelectedIds, getCheckboxProps: () => ({ disabled: producerSaving }) }}
            columns={[
              { title: '文章 ID', dataIndex: 'id', render: (id: string) => id.slice(0, 8) },
              { title: '发布网站', dataIndex: 'website', render: (id: string | null) => managedWebsites.find(site => site.id === id)?.name || id || '未设置' },
              { title: '备注', dataIndex: 'notes', ellipsis: true, render: (note: string | null) => note || '-' },
              { title: '当前生成者', render: (_: unknown, article: Article) => {
                const task = filteredTasks.find(item => item.id === article.task_id);
                const id = articleProducerId(task?.content_producer_id, article);
                return producers.find(person => person.id === id)?.name || '未分配';
              } },
            ]}
          />
        </Space>
      </Modal>

      {/* 编辑任务弹窗 */}
      <Modal
        title={`编辑任务 - ${editModal.record?.city || ''}`}
        open={editModal.visible}
        onCancel={() => setEditModal({ visible: false, record: null, tasks: [] })}
        footer={null}
        width={600}
      >
        {editModal.record && (
          <Form
            layout="vertical"
            onFinish={handleSaveEdit}
            initialValues={{
              websites: editModal.tasks[0]?.websites || [],
              prompt_type: editModal.tasks[0]?.prompt_type || '',
              writing_suggestions: editModal.tasks[0]?.writing_suggestions || '',
            }}
          >
            <Form.Item
              name="websites"
              label="发布网站"
              rules={[{ required: true, message: '请选择发布网站' }]}
            >
              <Select
                mode="multiple"
                placeholder="选择发布网站"
                showSearch
                filterOption={(input, option) =>
                  String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                }
                options={[...DEFAULT_WEBSITES]}
              />
            </Form.Item>

            <Form.Item
              name="prompt_type"
              label="提示词类型"
              rules={[{ required: true, message: '请选择提示词类型' }]}
            >
              <Select
                placeholder="选择提示词类型"
                options={promptTypes.map(p => ({ label: p.type, value: p.id }))}
              />
            </Form.Item>

            <Form.Item
              name="writing_suggestions"
              label="写作建议/备注"
            >
              <Input.TextArea
                placeholder="输入写作建议或备注"
                rows={3}
              />
            </Form.Item>

            <Form.Item>
              <Space>
                <Button type="primary" htmlType="submit">
                  保存
                </Button>
                <Button onClick={() => setEditModal({ visible: false, record: null, tasks: [] })}>
                  取消
                </Button>
              </Space>
            </Form.Item>
          </Form>
        )}
      </Modal>

      {/* 编辑文章弹窗 */}
      <ArticleEditModal
        visible={articleEditModal.visible}
        article={articleEditModal.article}
        onCancel={() => setArticleEditModal({ visible: false, article: null })}
        onSave={handleSaveArticleEdit}
        managedWebsites={managedWebsites}
      />

      {/* 批量修改网站弹窗 */}
      <Modal
        title="批量修改发布网站"
        open={batchWebsiteModalVisible}
        onCancel={() => { setBatchWebsiteModalVisible(false); setBatchNewWebsite(''); }}
        onOk={handleBatchUpdateWebsite}
        confirmLoading={loading}
        width={450}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Text>
            已选择 {selectedRowKeys.length} 个分组，
            当前筛选：{statusFilter === 'all' ? '全部状态' : statusFilter === 'draft' ? '未生成' : statusFilter === 'ready' ? '待发布' : '已完成'}
            / {websiteFilter === 'all' ? '全部网站' : managedWebsites.find(w => w.id === websiteFilter)?.name || websiteFilter}
          </Text>
          <Form layout="vertical">
            <Form.Item label="选择新网站" required>
              <Select
                value={batchNewWebsite || undefined}
                onChange={(v) => setBatchNewWebsite(v)}
                placeholder="请选择新的发布网站"
                style={{ width: '100%' }}
                options={managedWebsites.map(w => ({
                  label: `${w.name} (${w.platform})`,
                  value: w.id,
                }))}
              />
            </Form.Item>
          </Form>
          <Text type="secondary" style={{ fontSize: 12 }}>
            提示：将更新所选分组中符合当前筛选条件的所有文章的发布网站
          </Text>
        </Space>
      </Modal>

      {/* 批量修改提示词类型弹窗 */}
      <Modal
        title="批量修改提示词类型"
        open={batchPromptTypeModalVisible}
        onCancel={() => { setBatchPromptTypeModalVisible(false); setBatchNewPromptType(''); }}
        onOk={handleBatchUpdatePromptType}
        confirmLoading={loading}
        width={450}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Text>
            已选择 {selectedRowKeys.length} 个分组
          </Text>
          <Form layout="vertical">
            <Form.Item label="选择新提示词类型" required>
              <Select
                value={batchNewPromptType || undefined}
                onChange={(v) => setBatchNewPromptType(v)}
                placeholder="请选择新的提示词类型"
                style={{ width: '100%' }}
                options={promptTypes.map(p => ({
                  label: p.type,
                  value: p.id,
                }))}
              />
            </Form.Item>
          </Form>
          <Text type="secondary" style={{ fontSize: 12 }}>
            提示：将更新所选分组中所有任务的提示词类型
          </Text>
        </Space>
      </Modal>

      <Modal
        title="批量修改截止日期"
        open={batchDeadlineModalVisible}
        onCancel={() => { if (!batchDeadlineSaving) setBatchDeadlineModalVisible(false); }}
        onOk={() => void handleBatchUpdateDeadline()}
        okText={batchDeadlineFailures.length ? '重试失败任务' : '确认修改'}
        okButtonProps={{ loading: batchDeadlineSaving, disabled: !batchNewDeadline || !batchDeadlineTargetIds.length }}
        cancelButtonProps={{ disabled: batchDeadlineSaving }}
        width={520}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Text>已选择 {selectedRowKeys.length} 个分组，当前筛选命中 <Text strong>{batchDeadlineTargetIds.length + batchDeadlineUpdatedCount}</Text> 个待修改任务；<Text strong>{batchDeadlineSkippedIds.length}</Text> 个已发布完成任务会跳过。</Text>
          <Text type="secondary">仅修改当前状态、网站和提示词筛选中可见文章所属任务的截止日期。部分文章已发布但任务尚未全部完成的，仍会修改。</Text>
          <div><Text strong>新截止日期：</Text><DatePicker value={batchNewDeadline} onChange={setBatchNewDeadline} format="YYYY-MM-DD" disabled={batchDeadlineSaving || batchDeadlineUpdatedCount > 0} /></div>
          {batchDeadlineFailures.length > 0 && <Alert
            type="error"
            showIcon
            title={`${batchDeadlineFailures.length} 个任务修改失败`}
            description={<div style={{ maxHeight: 160, overflowY: 'auto' }}>{batchDeadlineFailures.map(item => <div key={item.taskId}>{item.taskId}：{item.error}</div>)}</div>}
          />}
        </Space>
      </Modal>
    </Space>
  );
}

// 开始创建页面 - 包含单个创建和批量创建子标签
function CreateTaskPage() {
  const { createTask } = useTasks();
  const [activeSubTab, setActiveSubTab] = useState('single');
  const [loading, setLoading] = useState(false);

  const handleSingleSubmit = async (taskData: any) => {
    setLoading(true);
    try {
      await createTask(taskData);
      message.success('任务创建成功！');
    } catch (error: any) {
      message.error('任务创建失败: ' + (error.message || '请检查数据库表是否已创建'));
    } finally {
      setLoading(false);
    }
  };

  const handleBatchSubmit = async (tasks: BatchCreationTask[], intent: BatchCreationIntent, onProgress: (progress: BatchCreationProgress) => void): Promise<BatchCreationProgress> => {
    setLoading(true);
    try {
      const result = await createBatchOnce(tasks, intent, batchCreationGateway, onProgress);
      message.success(`成功创建 ${tasks.length} 个任务！`);
      // 批量创建成功后，向飞书群发送一条汇总通知（通知失败不影响主流程）
      if (tasks.length > 0) {
        sendBatchCreatedNotification(tasks).catch((err) => {
          console.error('飞书群通知发送失败:', err);
          const msg = err?.message || '';
          // fetch 直接 reject（Failed to fetch / NetworkError）说明浏览器连不上服务端接口
          const isNetworkError = !msg || /fetch|network/i.test(msg);
          message.warning(
            isNetworkError
              ? '飞书群通知未发出：当前网络无法连接通知服务（任务已创建成功；如需通知可开启代理后重试）'
              : `飞书群通知未发出：${msg}（任务已创建成功）`
          );
        });
      }
      return result;
    } catch (error: any) {
      console.error('批量创建失败:', error);
      throw error; // 向上抛出，让调用方知道失败了
    } finally {
      // 即使中途失败也可能已有部分任务写入；切换到「已创建」时必须重新读取。
      invalidateTasksCache();
      setLoading(false);
    }
  };

  return (
    <Tabs
      activeKey={activeSubTab}
      onChange={setActiveSubTab}
      items={[
        {
          key: 'single',
          label: '单个创建',
          children: <SingleTaskForm onSubmit={handleSingleSubmit} loading={loading} />,
        },
        {
          key: 'batch',
          label: '批量创建',
          children: <BatchTaskForm onSubmit={handleBatchSubmit} loading={loading} />,
        },
      ]}
      size="large"
    />
  );
}

// 删除逾期任务页面
function OverdueTasksDeleter() {
  const { tasks, loading, refreshTasks, deleteTask } = useTasks();

  // 按日期分组逾期任务（截止日期 < 今天 且 有未发布文章）
  const overdueByDate = useMemo(() => {
    const today = dayjs().startOf('day');
    const groups: Record<string, { date: dayjs.Dayjs; taskList: typeof tasks; taskCount: number; articleCount: number }> = {};

    tasks.forEach(task => {
      const deadline = dayjs(task.deadline).startOf('day');
      if (!deadline.isBefore(today)) return;
      // 只保留有未完成文章的任务
      const hasIncomplete = (task.articles || []).some((a: Article) => a.status !== 'published');
      if (!hasIncomplete) return;

      const key = deadline.format('YYYY-MM-DD');
      if (!groups[key]) {
        groups[key] = { date: deadline, taskList: [], taskCount: 0, articleCount: 0 };
      }
      groups[key].taskList.push(task);
      groups[key].taskCount++;
      groups[key].articleCount += (task.articles || []).filter((a: Article) => a.status !== 'published').length;
    });

    return Object.values(groups).sort((a, b) => a.date.isBefore(b.date) ? -1 : 1);
  }, [tasks]);

  const handleDeleteDate = async (dateKey: string) => {
    const group = overdueByDate.find(g => g.date.format('YYYY-MM-DD') === dateKey);
    if (!group) return;

    Modal.confirm({
      title: '确认删除',
      icon: <ExclamationCircleOutlined />,
      content: `确定删除 ${group.date.format('YYYY年M月D日')} 的 ${group.taskCount} 个逾期未完成任务（共 ${group.articleCount} 篇文章）？已完成的不受影响。此操作不可恢复`,
      okText: '删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          for (const task of group.taskList) {
            await deleteTask(task.id);
          }
          message.success(`已删除 ${group.date.format('M月D日')} 的 ${group.taskCount} 个逾期任务`);
          refreshTasks();
        } catch {
          message.error('删除失败，请重试');
        }
      },
    });
  };

  const totalTaskCount = overdueByDate.reduce((sum, g) => sum + g.taskCount, 0);
  const totalArticleCount = overdueByDate.reduce((sum, g) => sum + g.articleCount, 0);

  const handleDeleteAll = async () => {
    if (overdueByDate.length === 0) return;
    Modal.confirm({
      title: '⚠️ 危险操作 - 删除全部逾期任务',
      icon: <ExclamationCircleOutlined />,
      content: (
        <div>
          <p>确定要<strong>一次性删除全部 {totalTaskCount} 个逾期任务</strong>（共 {totalArticleCount} 篇未完成文章）吗？</p>
          <p style={{ color: '#ff4d4f' }}>此操作将删除所有日期分组的逾期任务，已完成的不受影响。此操作<strong>不可恢复</strong>！</p>
        </div>
      ),
      okText: '确认全部删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          for (const group of overdueByDate) {
            for (const task of group.taskList) {
              await deleteTask(task.id);
            }
          }
          message.success(`已成功删除全部 ${totalTaskCount} 个逾期任务`);
          refreshTasks();
        } catch {
          message.error('部分删除失败，请重试');
        }
      },
    });
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Row justify="space-between" align="middle">
        <Col>
          <Space direction="vertical" size={2}>
            <Title level={4} style={{ margin: 0 }}>删除逾期任务</Title>
            <Text type="secondary">以下为截止日期早于今天、且有未完成文章的逾期任务。点击删除将只删除未完成的任务，已完成的不会被影响。</Text>
          </Space>
        </Col>
        {!loading && overdueByDate.length > 1 && (
          <Col>
            <Button
              type="primary"
              danger
              icon={<DeleteOutlined />}
              onClick={handleDeleteAll}
            >
              全部删除（{totalTaskCount} 个任务）
            </Button>
          </Col>
        )}
      </Row>

      {loading && <Text type="secondary">加载中...</Text>}

      {!loading && overdueByDate.length === 0 && (
        <Empty description="暂无逾期任务" />
      )}

      {overdueByDate.map(group => (
        <Card
          key={group.date.format('YYYY-MM-DD')}
          size="small"
          style={{ borderLeft: '4px solid #ff4d4f' }}
        >
          <Row justify="space-between" align="middle">
            <Col>
              <Space direction="vertical" size={2}>
                <Text strong style={{ fontSize: 16 }}>{group.date.format('YYYY年M月D日')}</Text>
                <Text type="secondary">
                  {group.taskCount} 个逾期任务 · {group.articleCount} 篇未完成文章
                </Text>
              </Space>
            </Col>
            <Col>
              <Button
                type="primary"
                danger
                icon={<DeleteOutlined />}
                onClick={() => handleDeleteDate(group.date.format('YYYY-MM-DD'))}
              >
                删除
              </Button>
            </Col>
          </Row>
        </Card>
      ))}
    </Space>
  );
}

// 主组件
export default function TaskCreator({ defaultView = 'create', onTasksUpdated }: { defaultView?: 'create' | 'created' | 'overdue'; onTasksUpdated?: () => void }) {
  return (
    <div style={{ width: '100%', padding: '24px' }}>
      <Card title="创建内容生产和发布任务" bordered={false}>
        {defaultView === 'create' ? (
          <CreateTaskPage />
        ) : defaultView === 'created' ? (
          <CreatedTasksList onTasksUpdated={onTasksUpdated} />
        ) : (
          <OverdueTasksDeleter />
        )}
      </Card>
    </div>
  );
}
