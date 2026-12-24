import { useQueryClient } from '@tanstack/react-query'
import { Suspense, useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Avatar,
  Breadcrumb,
  Button,
  Drawer,
  Dropdown,
  Layout as AntLayout,
  Menu,
  Space,
  Spin,
  Tag,
  Tooltip,
  message,
} from 'antd'
import {
  AlertOutlined,
  BarChartOutlined,
  BellOutlined,
  BugOutlined,
  CheckCircleOutlined,
  CloudServerOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  ContainerOutlined,
  DashboardOutlined,
  DeploymentUnitOutlined,
  ExperimentOutlined,
  GithubOutlined,
  LeftOutlined,
  LockOutlined,
  LogoutOutlined,
  NotificationOutlined,
  MenuOutlined,
  PullRequestOutlined,
  PlayCircleOutlined,
  ReadOutlined,
  RightOutlined,
  SearchOutlined,
  ScheduleOutlined,
  SendOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import type { MenuProps } from 'antd'
import { logout } from '../services/auth'
import { useCurrentUser } from '../hooks/useCurrentUser'
import BrandMark from './BrandMark'
import ChangePasswordModal from './ChangePasswordModal'
import './Layout.css'

const { Header, Sider, Content } = AntLayout

type NavigationItem = NonNullable<MenuProps['items']>[number]

const imageMenuKey = 'images'
const submenuChevron = <RightOutlined className="app-submenu-chevron" aria-hidden />

const primaryNavigation: NavigationItem[] = [
  { key: '/', icon: <DashboardOutlined />, label: '运营总览' },
  {
    type: 'group',
    label: '研发交付',
    children: [
      { key: '/project', icon: <GithubOutlined />, label: '项目动态' },
      { key: '/pr-pipeline', icon: <PullRequestOutlined />, label: 'PR 流水线' },
      {
        key: '/ci',
        icon: <CheckCircleOutlined />,
        label: 'CI 运行',
        children: [
          { key: '/ci/config', label: '配置' },
          { key: '/ci/daily-report', label: '综合报告' },
          { key: '/ci/nightly-cases', label: 'Nightly 用例' },
          { key: '/ci/workflow-status', label: 'Workflow 状态' },
          { key: '/ci/daily-failure', label: '每日失败追踪' },
          { key: '/ci/agent-evaluation', label: 'Agent 评价' },
        ],
      },
      { key: '/runners', icon: <DeploymentUnitOutlined />, label: 'Runner 管理' },
      {
        key: '/workflow-actions',
        icon: <PlayCircleOutlined />,
        label: 'Actions',
        children: [
          { key: '/workflow-actions/commands', label: '命令触发' },
          { key: '/workflow-actions/logs', label: '操作日志' },
        ],
      },
      {
        key: imageMenuKey,
        icon: <ContainerOutlined />,
        label: '镜像',
        children: [
          { key: '/image-build', label: '构建' },
          { key: '/image-build-monitor', label: '监控' },
        ],
      },
      {
        key: '/daily-pipeline',
        icon: <ScheduleOutlined />,
        label: 'Daily流水线',
        children: [
          { key: '/daily-pipeline/overview', label: '概览' },
          { key: '/daily-pipeline/configuration', label: '配置' },
          { key: '/daily-pipeline/cases', label: 'daily用例' },
          { key: '/daily-pipeline/collection', label: '流水线采集' },
          { key: '/daily-pipeline/issue-tracking', label: '问题跟踪' },
          { key: '/daily-pipeline/agent-evaluation', label: 'Agent 评价' },
        ],
      },
      { key: '/release-management', icon: <CloudUploadOutlined />, label: '发布件管理' },
    ],
  },
  {
    type: 'group',
    label: '质量与模型',
    children: [
      { key: '/test-board', icon: <DashboardOutlined />, label: '测试质量' },
      { key: '/models', icon: <ExperimentOutlined />, label: '模型验证' },
      { key: '/upstream-test', icon: <DeploymentUnitOutlined />, label: '上游测试' },
      { key: '/issue-board', icon: <BugOutlined />, label: 'Issue看板' },
      { key: '/code-metrics', icon: <CodeOutlined />, label: '代码健康' },
    ],
  },
  {
    type: 'group',
    label: '资源与响应',
    children: [
      { key: '/resources', icon: <CloudServerOutlined />, label: '算力资源' },
      { key: '/alert-rules', icon: <BellOutlined />, label: '告警规则' },
      { key: '/issue-diagnosis', icon: <SearchOutlined />, label: 'AI 问题定位' },
      ...(import.meta.env.DEV
        ? [{ key: '/logs', icon: <ReadOutlined />, label: '日志中心' }]
        : []),
    ],
  },
]

const adminNavigation: NavigationItem = {
  type: 'group',
  label: '管理中心',
  children: [
    { key: '/user-stats', icon: <BarChartOutlined />, label: '用户统计' },
    { key: '/admin', icon: <SettingOutlined />, label: '系统配置' },
    { key: '/admin/github-operations', icon: <GithubOutlined />, label: 'GitHub 操作记录' },
    { key: '/admin/notifications', icon: <NotificationOutlined />, label: '通知服务' },
    { key: '/admin/daily-report', icon: <SendOutlined />, label: '每日运行报告' },
  ],
}

const routeMeta = [
  { prefix: '/issue-diagnosis', title: 'AI 问题定位', section: '资源与响应' },
  { prefix: '/code-metrics', title: '代码健康', section: '质量与模型' },
  { prefix: '/upstream-test', title: '上游测试', section: '质量与模型' },
  { prefix: '/issue-board', title: 'Issue看板', section: '质量与模型' },
  { prefix: '/pr-pipeline', title: 'PR 流水线', section: '研发交付' },
  { prefix: '/test-board', title: '测试质量', section: '质量与模型' },
  { prefix: '/resources', title: '算力资源', section: '资源与响应' },
  { prefix: '/alert-rules', title: '告警规则', section: '资源与响应' },
  { prefix: '/models', title: '模型验证', section: '质量与模型' },
  { prefix: '/project', title: '项目动态', section: '研发交付' },
  { prefix: '/contributor-board', title: '贡献者分析', section: '研发交付' },
  { prefix: '/ci/workflow-status', title: 'CI 运行 · Workflow 状态', section: '研发交付' },
  { prefix: '/ci/nightly-cases', title: 'CI 运行 · Nightly 用例', section: '研发交付' },
  { prefix: '/ci/daily-failure', title: 'CI 运行 · 每日失败追踪', section: '研发交付' },
  { prefix: '/ci/agent-evaluation', title: 'CI 运行 · Agent 评价', section: '研发交付' },
  { prefix: '/ci/daily-report', title: 'CI 运行 · 综合报告', section: '研发交付' },
  { prefix: '/ci/config', title: 'CI 运行 · 配置', section: '研发交付' },
  { prefix: '/ci', title: 'CI 运行', section: '研发交付' },
  { prefix: '/runners', title: 'Runner 管理', section: '研发交付' },
  { prefix: '/workflow-actions/commands', title: 'Actions · 命令触发', section: '研发交付' },
  { prefix: '/workflow-actions/logs', title: 'Actions · 操作日志', section: '研发交付' },
  { prefix: '/image-build', title: '镜像 · 构建', section: '研发交付' },
  { prefix: '/image-build-monitor', title: '镜像 · 监控', section: '研发交付' },
  { prefix: '/daily-pipeline/overview', title: 'Daily流水线 · 概览', section: '研发交付' },
  { prefix: '/daily-pipeline/cases', title: 'Daily流水线 · daily用例', section: '研发交付' },
  { prefix: '/daily-pipeline/configuration', title: 'Daily流水线 · 配置', section: '研发交付' },
  { prefix: '/daily-pipeline/collection', title: 'Daily流水线 · 流水线采集', section: '研发交付' },
  { prefix: '/daily-pipeline/issue-tracking', title: 'Daily流水线 · 问题跟踪', section: '研发交付' },
  { prefix: '/daily-pipeline/agent-evaluation', title: 'Daily流水线 · Agent 评价', section: '研发交付' },
  { prefix: '/daily-pipeline/processing-progress', title: 'Daily流水线 · 处理进展', section: '研发交付' },
  { prefix: '/daily-pipeline', title: 'Daily流水线', section: '研发交付' },
  { prefix: '/release-management', title: '发布件管理', section: '研发交付' },
  { prefix: '/logs', title: '日志中心', section: '资源与响应' },
  { prefix: '/user-stats', title: '用户统计', section: '管理中心' },
  { prefix: '/admin/github-operations', title: 'GitHub 操作记录', section: '管理中心' },
  { prefix: '/admin/notifications', title: '通知服务', section: '管理中心' },
  { prefix: '/admin/daily-report', title: '每日运行报告', section: '管理中心' },
  { prefix: '/admin/ci-board-config', title: 'CI 看板配置', section: '管理中心' },
  { prefix: '/admin/model-board-config', title: '模型看板配置', section: '管理中心' },
  { prefix: '/admin/project-board-config', title: '项目看板配置', section: '管理中心' },
  { prefix: '/admin/resource-dashboard-config', title: '资源看板配置', section: '管理中心' },
  { prefix: '/admin', title: '系统配置', section: '管理中心' },
]

function getSelectedNavigation(pathname: string) {
  if (pathname === '/') return '/'
  // 匹配最长前缀，避免 /admin 吞掉所有 /admin/xxx 子路由
  const match = routeMeta
    .filter((item) => pathname.startsWith(item.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0]
  return match?.prefix || pathname
}

// Refetch only the active data queries for a reselected Daily submenu.
const dailyMenuQueries: Record<string, readonly string[]> = {
  '/daily-pipeline/configuration': ['trigger-config', 'cases', 'schedule-preview', 'failure-notification-config', 'notification-records', 'analysis-model'],
  '/daily-pipeline/cases': ['cases'],
  '/daily-pipeline/collection': ['collection-runs'],
  '/daily-pipeline/issue-tracking': ['failed-cases', 'issues'],
  '/daily-pipeline/agent-evaluation': ['agent-evaluation'],
}

function Layout() {
  const [changePasswordModalOpen, setChangePasswordModalOpen] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('navigation_collapsed') === 'true')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const location = useLocation()
  const { data: currentUser } = useCurrentUser()
  const hasAdminRole = currentUser?.role === 'admin' || currentUser?.role === 'super_admin'
  const isSuperAdmin = currentUser?.role === 'super_admin'

  useEffect(() => {
    localStorage.setItem('navigation_collapsed', String(collapsed))
  }, [collapsed])

  const navigationItems = useMemo(() => {
    const items = hasAdminRole ? [...primaryNavigation, adminNavigation] : primaryNavigation
    if (isSuperAdmin) {
      return [
        ...items.map((item: NavigationItem) => {
          if (item?.type === 'group' && item.label === '研发交付') {
            return {
              ...item,
              children: [
                ...(item.children ?? []),
                { key: '/contributor-board', icon: <CodeOutlined />, label: '贡献者分析' },
              ],
            }
          }
          return item
        }),
      ]
    }
    return items
  }, [hasAdminRole, isSuperAdmin])
  const selectedKey = getSelectedNavigation(location.pathname)
  const defaultOpenKeys = [
    ...(selectedKey.startsWith('/ci') ? ['/ci'] : []),
    ...(selectedKey.startsWith('/workflow-actions/') ? ['/workflow-actions'] : []),
    ...(selectedKey.startsWith('/daily-pipeline') ? ['/daily-pipeline'] : []),
    ...(['/image-build', '/image-build-monitor'].includes(selectedKey) ? [imageMenuKey] : []),
  ]
  const currentPage = routeMeta.find((item) => item.prefix === selectedKey) || {
    title: '运营总览',
    section: '社区运维',
  }
  const breadcrumbItems = [currentPage.section, ...currentPage.title.split(' · ')]
    .map((title) => ({ title }))

  const handleLogout = async () => {
    try {
      await logout()
    } catch (error) {
      console.error('Logout error:', error)
    } finally {
      localStorage.removeItem('access_token')
      localStorage.removeItem('refresh_token')
      localStorage.removeItem('user_info')
      message.success('已安全退出')
      navigate('/login')
    }
  }

  const userMenuItems: MenuProps['items'] = [
    {
      key: 'change-password',
      icon: <LockOutlined />,
      label: '修改密码',
      onClick: () => setChangePasswordModalOpen(true),
    },
    { type: 'divider' },
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: handleLogout },
  ]

  const roleLabel: Record<string, string> = {
    super_admin: '超级管理员',
    admin: '管理员',
    user: '社区成员',
  }

  const handleNavigate: MenuProps['onClick'] = ({ key }) => {
    setMobileMenuOpen(false)
    const queryNames = dailyMenuQueries[key]
    if (queryNames && key === location.pathname.replace(/\/+$/, '')) {
      for (const name of queryNames) {
        void queryClient.refetchQueries({ queryKey: ['daily-pipeline', name], type: 'active' })
      }
      return
    }
    navigate(key)
  }

  return (
    <AntLayout className="app-shell">
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      <Sider
        className="app-sider"
        width={264}
        collapsedWidth={80}
        collapsed={collapsed}
        trigger={null}
        theme="dark"
      >
        <div className="app-brand">
          <BrandMark title="vLLM Ascend" className="app-brand-logo" />
        </div>

        <nav className="app-nav" aria-label="主导航">
          <Menu
            theme="dark"
            mode="inline"
            defaultOpenKeys={defaultOpenKeys}
            expandIcon={submenuChevron}
            selectedKeys={[selectedKey]}
            items={navigationItems}
            onClick={handleNavigate}
            inlineCollapsed={collapsed}
            className="app-menu"
          />
        </nav>

        <div className="app-sider-footer">
          {!collapsed && (
            <div className="environment-status">
              <span className="status-dot" />
              <div>
                <strong>社区服务运行中</strong>
                <span>Production workspace</span>
              </div>
            </div>
          )}
          <Tooltip title={collapsed ? '展开导航' : '收起导航'} placement="right">
            <Button
              type="text"
              icon={collapsed ? <RightOutlined /> : <LeftOutlined />}
              onClick={() => setCollapsed((value) => !value)}
              className="sider-collapse-button"
              aria-label={collapsed ? '展开导航' : '收起导航'}
            />
          </Tooltip>
        </div>
      </Sider>

      <AntLayout className="app-main-layout">
        <Header className="app-header">
          <div className="app-header-left">
            <Button
              type="text"
              icon={<MenuOutlined />}
              onClick={() => setMobileMenuOpen(true)}
              className="mobile-menu-toggle"
              aria-label="打开导航菜单"
            />
            <div className="mobile-brand">
              <BrandMark />
            </div>
            <div className="page-context">
              <Breadcrumb items={breadcrumbItems} />
            </div>
          </div>

          <Space className="app-header-actions" size={10}>
            <Tooltip title="进入 AI 问题定位">
              <Button
                icon={<AlertOutlined />}
                onClick={() => navigate('/issue-diagnosis')}
                className="header-action-button"
                aria-label="进入 AI 问题定位"
              >
                快速诊断
              </Button>
            </Tooltip>
            <Dropdown menu={{ items: userMenuItems }} placement="bottomRight" arrow>
              <Button type="text" className="user-menu-trigger" aria-label="打开用户菜单">
                <Avatar className="user-avatar">
                  {(currentUser?.username || 'U').charAt(0).toUpperCase()}
                </Avatar>
                <span className="user-copy">
                  <strong>{currentUser?.username || '用户'}</strong>
                  <span>{roleLabel[currentUser?.role || 'user'] || currentUser?.role}</span>
                </span>
              </Button>
            </Dropdown>
          </Space>
        </Header>

        <Content
          id="main-content"
          className={[
            '/ci/workflow-status',
            '/ci/nightly-cases',
            '/ci/daily-failure',
            '/ci/agent-evaluation',
            '/ci/daily-report',
            '/ci/config',
            '/workflow-actions/commands',
            '/image-build',
            '/daily-pipeline/overview',
            '/daily-pipeline/cases',
            '/daily-pipeline/configuration',
            '/daily-pipeline/collection',
            '/daily-pipeline/issue-tracking',
            '/daily-pipeline/agent-evaluation',
            '/daily-pipeline/processing-progress',
            '/admin/github-operations',
          ]
            .includes(location.pathname.replace(/\/+$/, '')) || location.pathname.startsWith('/ci/config/') || location.pathname.startsWith('/image-build/collection/runs/') || location.pathname.startsWith('/daily-pipeline/cases/') || location.pathname.startsWith('/daily-pipeline/collection/runs/') || location.pathname.startsWith('/daily-pipeline/issue-tracking/')
            ? 'app-content app-content-wide'
            : 'app-content'}
        >
          <Suspense
            fallback={
              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 260 }}>
                <Spin size="large" />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </Content>
      </AntLayout>

      <Drawer
        title={<span className="drawer-title">vLLM Ascend · 导航</span>}
        placement="left"
        width={304}
        onClose={() => setMobileMenuOpen(false)}
        open={mobileMenuOpen}
        className="app-mobile-drawer"
      >
        <Menu
          mode="inline"
          defaultOpenKeys={defaultOpenKeys}
          expandIcon={submenuChevron}
          selectedKeys={[selectedKey]}
          items={navigationItems}
          onClick={handleNavigate}
        />
        <Tag className="drawer-environment-tag" color="success">Production · 服务运行中</Tag>
      </Drawer>

      <ChangePasswordModal
        open={changePasswordModalOpen}
        onClose={() => setChangePasswordModalOpen(false)}
        onSuccess={() => {}}
      />
    </AntLayout>
  )
}

export default Layout
