import { useState, useEffect } from 'react';
import { Layout, Menu, Card, Typography, Alert, Button, Space, Badge, Tag } from 'antd';
import {
  PlusCircleOutlined,
  EditOutlined,
  GlobalOutlined,
  DatabaseOutlined,
  CopyOutlined,
  FileAddOutlined,
  AppstoreAddOutlined,
  SettingOutlined,
  UnorderedListOutlined,
  FileTextOutlined,
  FileOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  BookOutlined,
  LockOutlined,
  UnlockOutlined,
  DeleteOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
} from '@ant-design/icons';
import TaskCreator from './components/TaskCreator';
import ContentWriter from './components/ContentWriter';
import TaskPublisher from './components/TaskPublisher';
import WebsiteManager from './components/WebsiteManager';
import PromptManager from './components/PromptManager';
import CorpusManager from './components/CorpusManager';
import RankingImport from './components/RankingImport';
import ArticleReview from './components/ArticleReview';
import ContentProducerManager from './components/ContentProducerManager';
import Settings from './components/Settings';
import ErrorBoundary from './components/ErrorBoundary';
import { supabase } from './supabase';
import type { UserRole, TaskWithArticles, Task, Article } from './types';
import dayjs from 'dayjs';

const { Header, Content, Sider } = Layout;
const { Title, Paragraph } = Typography;

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;

// 子页面类型
type CreatorSubPage = 'create' | 'ranking' | 'created' | 'websites' | 'producers' | 'overdue';
type WriterSubPage = 'prompts' | 'corpus' | 'draft' | 'review' | 'ready' | 'completed';
type PublisherSubPage = 'tasks' | 'ready' | 'completed';
type SettingsSubPage = 'general' | 'notifications';
const RANKING_PAGE_STORAGE_KEY = 'content_task_ranking_page_active';

function SetupGuide() {
  const sqlScript = `-- 创建任务表
CREATE TABLE tasks (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  city TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  websites TEXT[] NOT NULL,
  prompt_type TEXT NOT NULL,
  writing_suggestions TEXT,
  deadline DATE NOT NULL,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed')),
  created_by TEXT DEFAULT 'system',
  generation_mode TEXT DEFAULT 'manual' CHECK (generation_mode IN ('manual', 'ai')),
  ai_status TEXT CHECK (ai_status IN ('pending', 'generating', 'completed', 'failed'))
);

CREATE TABLE content_producers (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE tasks ADD COLUMN content_producer_id UUID REFERENCES content_producers(id) ON DELETE RESTRICT;
GRANT SELECT, INSERT, UPDATE ON content_producers TO anon, authenticated;

-- 创建文章表
CREATE TABLE articles (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  task_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  content_producer_id UUID REFERENCES content_producers(id) ON DELETE RESTRICT,
  content TEXT DEFAULT '',
  status TEXT DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'published')),
  published_at TIMESTAMP WITH TIME ZONE,
  published_by TEXT
);

-- 创建设置表
CREATE TABLE settings (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  value TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 创建索引
CREATE INDEX idx_articles_task_id ON articles(task_id);
CREATE INDEX idx_articles_content_producer_id ON articles(content_producer_id);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_generation_mode ON tasks(generation_mode);
CREATE INDEX idx_tasks_ai_status ON tasks(ai_status);

-- 启用Realtime
ALTER PUBLICATION supabase_realtime ADD TABLE tasks;
ALTER PUBLICATION supabase_realtime ADD TABLE articles;

-- 如果表已存在，添加新字段
-- ALTER TABLE tasks ADD COLUMN generation_mode TEXT DEFAULT 'manual' CHECK (generation_mode IN ('manual', 'ai'));
-- ALTER TABLE tasks ADD COLUMN ai_status TEXT CHECK (ai_status IN ('pending', 'generating', 'completed', 'failed'));`;

  const handleCopy = () => {
    navigator.clipboard.writeText(sqlScript);
  };

  return (
    <Card title="数据库配置指南" style={{ maxWidth: 900, margin: '24px auto' }}>
      <Alert
        message="Supabase 未配置"
        description={
          <div>
            <Paragraph>
              请在 <code>.env</code> 文件中配置您的 Supabase 连接信息：
            </Paragraph>
            <pre style={{ background: '#f6f8fa', padding: 16, borderRadius: 6 }}>
              VITE_SUPABASE_URL=your_supabase_url{"\n"}
              VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
            </pre>
            <Paragraph>
              然后在 Supabase SQL Editor 中执行以下脚本创建表：
            </Paragraph>
          </div>
        }
        type="warning"
        showIcon
      />
      <div style={{ marginTop: 16, position: 'relative' }}>
        <Button
          icon={<CopyOutlined />}
          onClick={handleCopy}
          style={{ position: 'absolute', right: 8, top: 8 }}
        >
          复制
        </Button>
        <pre style={{ background: '#f6f8fa', padding: 16, borderRadius: 6, overflow: 'auto' }}>
          {sqlScript}
        </pre>
      </div>
    </Card>
  );
}

function App() {
  const [currentRole, setCurrentRole] = useState<UserRole | 'settings'>('creator');
  const [creatorSubPage, setCreatorSubPage] = useState<CreatorSubPage>(() => localStorage.getItem(RANKING_PAGE_STORAGE_KEY) === '1' ? 'ranking' : 'create');
  const [writerSubPage, setWriterSubPage] = useState<WriterSubPage>('draft');
  const [publisherSubPage, setPublisherSubPage] = useState<PublisherSubPage>('tasks');
  const [openKeys, setOpenKeys] = useState<string[]>(['creator', 'writer', 'publisher']);
  const [collapsed, setCollapsed] = useState(false);

  // 任务统计数据（用于菜单徽章）
  const [taskStats, setTaskStats] = useState({ draft: 0, ready: 0, completed: 0 });
  const [statsRefreshVersion, setStatsRefreshVersion] = useState(0);
  // 侧边栏统计使用的日期
  const [statsDate, setStatsDate] = useState<dayjs.Dayjs>(dayjs());
  // 是否锁定统计日期（锁定后不跟随页面选择器变化）
  const [isStatsLocked, setIsStatsLocked] = useState(false);

  // 获取任务统计数据（按文章数统计）
  useEffect(() => {
    const fetchTaskStats = async () => {
      try {
        // 使用 gte/lte 范围查询匹配 timestamp 类型的 deadline
        const startOfDay = statsDate.startOf('day').toISOString();
        const endOfDay = statsDate.endOf('day').toISOString();

        const { data: dateTasks } = await supabase
          .from('tasks')
          .select('id')
          .gte('deadline', startOfDay)
          .lte('deadline', endOfDay);

        if (!dateTasks || dateTasks.length === 0) {
          setTaskStats({ draft: 0, ready: 0, completed: 0 });
          return;
        }

        const taskIds = dateTasks.map(t => t.id);

        const { data: articlesData } = await supabase
          .from('articles')
          .select('status, task_id')
          .in('task_id', taskIds);

        if (!articlesData) return;

        const stats = { draft: 0, ready: 0, completed: 0 };
        articlesData.forEach(article => {
          if (article.status === 'draft') stats.draft++;
          else if (article.status === 'ready') stats.ready++;
          else if (article.status === 'published') stats.completed++;
        });

        setTaskStats(stats);
      } catch (err) {
        console.error('Error fetching task stats:', err);
      }
    };

    fetchTaskStats();
    const interval = setInterval(fetchTaskStats, 120000);
    return () => clearInterval(interval);
  }, [statsDate, statsRefreshVersion]);

  // 子页面通知 App 当前选中的日期（未锁定时自动跟随）
  const handleChildDateChange = (date: dayjs.Dayjs) => {
    if (!isStatsLocked) {
      setStatsDate(date);
    }
  };

  const menuItems = [
    {
      key: 'creator',
      icon: <PlusCircleOutlined />,
      label: '任务创建者',
      children: [
        {
          key: 'creator-create',
          icon: <FileAddOutlined />,
          label: '开始创建',
        },
        {
          key: 'creator-created',
          icon: <UnorderedListOutlined />,
          label: '已创建',
        },
        {
          key: 'creator-ranking',
          icon: <FileTextOutlined />,
          label: '上传排名分析表',
        },
        {
          key: 'creator-websites',
          icon: <SettingOutlined />,
          label: '发布网站管理',
        },
        {
          key: 'creator-producers',
          icon: <EditOutlined />,
          label: '生成者管理',
        },
        {
          key: 'creator-overdue',
          icon: <DeleteOutlined />,
          label: '删除逾期任务',
        },
      ],
    },
    {
      key: 'writer',
      icon: <EditOutlined />,
      label: '内容生成者',
      children: [
        {
          key: 'writer-draft',
          icon: <UnorderedListOutlined />,
          label: (
            <span>
              未生成
              <Badge count={taskStats.draft} style={{ marginLeft: 8, backgroundColor: '#ff4d4f' }} />
            </span>
          ),
        },
        {
          key: 'writer-review',
          icon: <FileTextOutlined />,
          label: '审核',
        },
        {
          key: 'writer-ready',
          icon: <ClockCircleOutlined />,
          label: (
            <span>
              待发布
              <Badge count={taskStats.ready} style={{ marginLeft: 8, backgroundColor: '#1890ff' }} />
            </span>
          ),
        },
        {
          key: 'writer-completed',
          icon: <CheckCircleOutlined />,
          label: (
            <span>
              已完成
              <Badge count={taskStats.completed} style={{ marginLeft: 8, backgroundColor: '#52c41a' }} />
            </span>
          ),
        },
        {
          key: 'writer-prompts',
          icon: <FileTextOutlined />,
          label: '文章提示词管理',
        },
        {
          key: 'writer-corpus',
          icon: <BookOutlined />,
          label: '语料库',
        },
      ],
    },
    {
      key: 'publisher',
      icon: <GlobalOutlined />,
      label: '发布执行者',
      children: [
        {
          key: 'publisher-tasks',
          icon: <UnorderedListOutlined />,
          label: '任务列表',
          children: [
            {
              key: 'publisher-ready',
              label: (
                <span>
                  待发布
                  <Badge count={taskStats.ready} style={{ marginLeft: 8, backgroundColor: '#1890ff' }} />
                </span>
              ),
            },
            {
              key: 'publisher-completed',
              label: (
                <span>
                  已完成
                  <Badge count={taskStats.completed} style={{ marginLeft: 8, backgroundColor: '#52c41a' }} />
                </span>
              ),
            },
          ],
        },
      ],
    },
    {
      key: 'settings',
      icon: <SettingOutlined />,
      label: '系统设置',
    },
  ];

  const renderContent = () => {
    if (!supabaseUrl || supabaseUrl === 'your_supabase_url') {
      return <SetupGuide />;
    }

    switch (currentRole) {
      case 'creator':
        switch (creatorSubPage) {
          case 'create':
            return <TaskCreator defaultView="create" />;
          case 'created':
            return <TaskCreator defaultView="created" onTasksUpdated={() => setStatsRefreshVersion(version => version + 1)} />;
          case 'ranking':
            return <RankingImport />;
          case 'websites':
            return <WebsiteManager />;
          case 'producers':
            return <ContentProducerManager />;
          case 'overdue':
            return <TaskCreator defaultView="overdue" />;
          default:
            return <TaskCreator defaultView="create" />;
        }
      case 'writer':
        switch (writerSubPage) {
          case 'draft':
            return <ContentWriter defaultStatus="draft" onOpenSettings={() => setCurrentRole('settings')} onDateChange={handleChildDateChange} />;
          case 'review':
            return <ArticleReview onStatusChange={() => setStatsRefreshVersion(version => version + 1)} />;
          case 'ready':
            return <ContentWriter defaultStatus="ready" onOpenSettings={() => setCurrentRole('settings')} onDateChange={handleChildDateChange} />;
          case 'completed':
            return <ContentWriter defaultStatus="completed" onOpenSettings={() => setCurrentRole('settings')} onDateChange={handleChildDateChange} />;
          case 'prompts':
            return <PromptManager />;
          case 'corpus':
            return <CorpusManager />;
          default:
            return <ContentWriter defaultStatus="draft" onOpenSettings={() => setCurrentRole('settings')} />;
        }
      case 'publisher':
        switch (publisherSubPage) {
          case 'tasks':
            return <TaskPublisher onDateChange={handleChildDateChange} />;
          case 'ready':
            return <TaskPublisher defaultStatus="ready" onDateChange={handleChildDateChange} />;
          case 'completed':
            return <TaskPublisher defaultStatus="completed" onDateChange={handleChildDateChange} />;
          default:
            return <TaskPublisher onDateChange={handleChildDateChange} />;
        }
      case 'settings':
        return <Settings />;
      default:
        return <TaskCreator />;
    }
  };

  // 当前页面唯一 key：渲染崩溃后切换菜单可重置错误边界，实现自动恢复
  const activePageKey =
    currentRole === 'creator'
      ? `creator-${creatorSubPage}`
      : currentRole === 'writer'
        ? `writer-${writerSubPage}`
        : currentRole === 'publisher'
          ? `publisher-${publisherSubPage}`
          : currentRole;

  return (
    <ErrorBoundary>
    <>
      <style>{`
        /* 一级菜单（主菜单）样式 */
        .custom-menu > .ant-menu-item,
        .custom-menu > .ant-menu-submenu > .ant-menu-submenu-title {
          color: #000 !important;
          font-size: 15px !important;
          font-weight: 600 !important;
          background-color: #b8b4b1 !important;
          border-radius: 8px;
          margin-bottom: 8px !important;
          transition: all 0.3s ease;
        }
        .custom-menu > .ant-menu-item:hover,
        .custom-menu > .ant-menu-submenu > .ant-menu-submenu-title:hover {
          background-color: #a8a4a1 !important;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
          transform: translateY(-1px);
        }
        .custom-menu > .ant-menu-item-selected {
          background-color: #6a6663 !important;
          border-radius: 8px;
          color: #000 !important;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        }
        /* 一级菜单选中样式 - 只有明确在 selectedKeys 中的才显示 */
        .custom-menu > .ant-menu-item-selected {
          color: #000 !important;
          background-color: #6a6663 !important;
        }
        /* 选中子菜单时，父菜单显示特定背景色 - 使用data-menu-id属性选择器 */
        .custom-menu > .ant-menu-submenu.ant-menu-submenu-selected > .ant-menu-submenu-title[data-menu-id*="creator"],
        .custom-menu > .ant-menu-submenu.ant-menu-submenu-selected > .ant-menu-submenu-title[data-menu-id*="writer"],
        .custom-menu > .ant-menu-submenu.ant-menu-submenu-selected > .ant-menu-submenu-title[data-menu-id*="publisher"] {
          background-color: #706b64 !important;
        }
        .custom-menu .ant-menu-sub {
          background-color: transparent !important;
        }
        /* 二级菜单（任务列表等）样式 - 更浅的颜色 */
        .custom-menu .ant-menu-sub .ant-menu-item {
          background-color: #e8e4e1 !important;
          font-size: 14px !important;
          color: #666 !important;
          font-weight: 400 !important;
        }
        .custom-menu .ant-menu-sub .ant-menu-item[data-key*="prompts"] {
          color: #000 !important;
          font-weight: 500 !important;
        }
        .custom-menu .ant-menu-sub .ant-menu-item:hover {
          background-color: #c4cacd !important;
        }
        .custom-menu .ant-menu-sub .ant-menu-item-selected {
          background-color: #c4cacd !important;
          color: #333 !important;
        }
        /* 折叠状态下的菜单样式 */
        .custom-menu.ant-menu-inline-collapsed {
          width: 52px !important;
        }
        .custom-menu.ant-menu-inline-collapsed > .ant-menu-item,
        .custom-menu.ant-menu-inline-collapsed > .ant-menu-submenu > .ant-menu-submenu-title {
          padding-inline: 0 !important;
          display: flex;
          justify-content: center;
          align-items: center;
        }
        .custom-menu.ant-menu-inline-collapsed .ant-menu-item-icon {
          font-size: 18px !important;
          line-height: 1;
        }
        /* 折叠后的弹出菜单（popup submenu）样式 */
        .custom-menu.ant-menu-inline-collapsed .ant-menu-submenu-popup .ant-menu-item {
          background-color: #e8e4e1 !important;
          color: #666 !important;
        }
        .custom-menu.ant-menu-inline-collapsed .ant-menu-submenu-popup .ant-menu-item:hover {
          background-color: #c4cacd !important;
        }
        .custom-menu.ant-menu-inline-collapsed .ant-menu-submenu-popup .ant-menu-item-selected {
          background-color: #c4cacd !important;
          color: #333 !important;
        }
        /* 弹出菜单子菜单项样式 */
        .custom-menu.ant-menu-inline-collapsed .ant-menu-submenu-popup .ant-menu-submenu-title {
          background-color: #b8b4b1 !important;
          color: #000 !important;
          font-weight: 600 !important;
        }
      `}</style>
      {/* translate="no" + notranslate：双重禁止浏览器/翻译扩展改写本应用 DOM，避免破坏 React Fiber 与 DOM 的对应关系 */}
      <Layout
        style={{ minHeight: '100vh', background: 'rgba(255, 248, 220, 0.25)' }}
        translate="no"
        className="notranslate"
      >
      <Sider 
        width={260}
        collapsedWidth={72}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        trigger={null}
        style={{ 
          background: '#ffffff',
          borderRadius: '0 24px 24px 0',
          overflow: 'hidden',
          transition: 'all 0.2s ease',
        }}
      >
        <div style={{
          padding: collapsed ? '16px 10px' : '24px 20px',
          borderBottom: '1px solid #333',
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'flex-start',
          transition: 'all 0.2s ease',
        }}>
          <Space align="center" size={collapsed ? 0 : 12}>
            <div style={{ 
              width: 44, 
              height: 44, 
              background: '#FFF8DC',
              borderRadius: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
              flexShrink: 0,
            }}>
              <BookOutlined style={{ fontSize: 24, color: '#5a5a5a' }} />
            </div>
            {!collapsed && (
              <div>
                <div style={{ color: '#333', fontSize: 18, fontWeight: 700, whiteSpace: 'nowrap' }}>内容管理系统</div>
                <div style={{ color: '#666', fontSize: 12, letterSpacing: 1, whiteSpace: 'nowrap' }}>Powered by rrrr</div>
              </div>
            )}
          </Space>
        </div>
        {/* 折叠按钮 */}
        <div style={{
          textAlign: 'center',
          padding: '4px 0',
          cursor: 'pointer',
          borderBottom: '1px solid #e8e8e8',
          background: '#fafafa',
          transition: 'all 0.2s ease',
        }}>
          <Button
            type="text"
            size="small"
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setCollapsed(!collapsed)}
            style={{ width: '100%', color: '#666', fontSize: 16 }}
          />
        </div>
        {/* 侧边栏统计日期锁定 */}
        {!collapsed && (
          <div style={{ padding: '8px 16px', borderBottom: '1px solid #e0e0e0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f5f5f5' }}>
            <span style={{ fontSize: 12, color: '#666' }}>
              统计日期: {statsDate.format('YYYY-MM-DD')}
              {isStatsLocked && <Tag color="blue" style={{ marginLeft: 6, fontSize: 11 }}>已锁定</Tag>}
            </span>
            <Button
              type="text"
              size="small"
              icon={isStatsLocked ? <LockOutlined /> : <UnlockOutlined />}
              onClick={() => setIsStatsLocked(!isStatsLocked)}
              title={isStatsLocked ? '解锁日期（跟随页面选择器）' : '锁定日期（不跟随选择器变化）'}
            />
          </div>
        )}
        <Menu
          mode="inline"
          theme="light"
          className="custom-menu"
          inlineCollapsed={collapsed}
          selectedKeys={
            currentRole === 'creator'
              ? ['creator', `creator-${creatorSubPage}`]
              : currentRole === 'writer'
                ? ['writer', `writer-${writerSubPage}`]
                : currentRole === 'publisher'
                  ? ['publisher', `publisher-${publisherSubPage}`]
                  : currentRole === 'settings'
                    ? ['settings']
                    : [currentRole]
          }
          openKeys={collapsed ? [] : openKeys}
          onOpenChange={setOpenKeys}
          style={{ 
            height: collapsed ? 'calc(100% - 67px)' : 'calc(100% - 130px)',
            background: '#e8e4e1',
            borderRight: 0,
            padding: '12px',
            borderRadius: '12px',
          }}
          items={menuItems}
          onClick={({ key }) => {
            if (key === 'creator-ranking') localStorage.setItem(RANKING_PAGE_STORAGE_KEY, '1');
            else localStorage.removeItem(RANKING_PAGE_STORAGE_KEY);
            if (key.startsWith('creator-')) {
              setCurrentRole('creator');
              setCreatorSubPage(key.replace('creator-', '') as CreatorSubPage);
            } else if (key.startsWith('writer-')) {
              setCurrentRole('writer');
              setWriterSubPage(key.replace('writer-', '') as WriterSubPage);
              if (!openKeys.includes('writer')) {
                setOpenKeys(prev => [...prev, 'writer']);
              }
              if (key === 'writer-draft' || key === 'writer-review' || key === 'writer-ready' || key === 'writer-completed' || key === 'writer-prompts' || key === 'writer-corpus') {
                // 保持 writer 菜单展开
              }
            } else if (key.startsWith('publisher-')) {
              setCurrentRole('publisher');
              setPublisherSubPage(key.replace('publisher-', '') as PublisherSubPage);
              if (!openKeys.includes('publisher')) {
                setOpenKeys(prev => [...prev, 'publisher']);
              }
              if (key === 'publisher-ready' || key === 'publisher-completed') {
                if (!openKeys.includes('publisher-tasks')) {
                  setOpenKeys(prev => [...prev, 'publisher-tasks']);
                }
              }
            } else if (key === 'creator') {
              setCurrentRole('creator');
              setCreatorSubPage('create');
              setOpenKeys(['creator']);
            } else if (key === 'writer') {
              setCurrentRole('writer');
              setWriterSubPage('draft');
              setOpenKeys(['writer']);
            } else if (key === 'publisher') {
              setCurrentRole('publisher');
              setPublisherSubPage('tasks');
              setOpenKeys(['publisher']);
            } else if (key === 'settings') {
              setCurrentRole('settings');
              setOpenKeys(['settings']);
            } else {
              setCurrentRole(key as UserRole);
            }
          }}
        />
      </Sider>
      <Layout style={{ background: 'rgba(255, 248, 220, 0.3)', padding: '32px' }}>
        <Content style={{ background: 'transparent', margin: 0, minHeight: 280 }}>
          <ErrorBoundary key={activePageKey}>
            {renderContent()}
          </ErrorBoundary>
        </Content>
      </Layout>
    </Layout>
    </>
    </ErrorBoundary>
  );
}

export default App;
