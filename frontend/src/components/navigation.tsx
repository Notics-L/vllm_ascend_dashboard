import type { MenuDataItem } from '@ant-design/pro-components'
import type { MenuProps } from 'antd'
import {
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
  NotificationOutlined,
  PullRequestOutlined,
  PlayCircleOutlined,
  ReadOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ScheduleOutlined,
  SendOutlined,
  SettingOutlined,
} from '@ant-design/icons'

export type NavItem = MenuDataItem & {
  wide?: 'page' | 'section'
  access?: 'admin' | 'super_admin'
  details?: Record<string, string>
  children?: NavItem[]
}

// Menu order, access, breadcrumbs and detail-page ownership live together.
// Route guards in App.tsx remain the authority for page access.
const navigation: NavItem[] = [
  { path: '/', icon: <DashboardOutlined />, name: '运营总览' },
  {
    key: 'delivery',
    icon: <RocketOutlined />,
    name: '研发交付',
    children: [
      { path: '/project', icon: <GithubOutlined />, name: '项目动态', details: { '/github-activity': '项目动态' } },
      { path: '/pr-pipeline', icon: <PullRequestOutlined />, name: 'PR 流水线' },
      {
        path: '/ci',
        icon: <CheckCircleOutlined />,
        name: 'CI 运行',
        children: [
          { path: '/ci/config', wide: 'section', name: '配置' },
          { path: '/ci/daily-report', wide: 'section', name: '综合报告' },
          { path: '/ci/nightly-cases', wide: 'section', name: 'Nightly 用例' },
          { path: '/ci/workflow-status', wide: 'section', name: 'Workflow 状态' },
          { path: '/ci/daily-failure', wide: 'section', name: '每日失败追踪' },
          { path: '/ci/agent-evaluation', name: 'Agent 评价' },
        ],
      },
      { path: '/runners', icon: <DeploymentUnitOutlined />, name: 'Runner 管理' },
      {
        path: '/workflow-actions',
        icon: <PlayCircleOutlined />,
        name: 'Actions',
        children: [
          { path: '/workflow-actions/commands', wide: 'page', name: '命令触发' },
          { path: '/workflow-actions/logs', name: '操作日志' },
        ],
      },
      {
        key: 'images',
        icon: <ContainerOutlined />,
        name: '镜像',
        children: [
          { path: '/image-build', wide: 'section', name: '构建' },
          { path: '/image-build-monitor', name: '监控' },
        ],
      },
      {
        path: '/daily-pipeline',
        icon: <ScheduleOutlined />,
        name: 'Daily 流水线',
        children: [
          { path: '/daily-pipeline/overview', wide: 'section', name: '概览' },
          { path: '/daily-pipeline/configuration', wide: 'section', name: '配置' },
          { path: '/daily-pipeline/cases', wide: 'section', name: 'Daily 用例' },
          { path: '/daily-pipeline/collection', wide: 'section', name: '流水线采集' },
          {
            path: '/daily-pipeline/issue-tracking', wide: 'section', name: '问题跟踪',
            details: { '/daily-pipeline/processing-progress': '处理进展' },
          },
          { path: '/daily-pipeline/agent-evaluation', wide: 'section', name: 'Agent 评价' },
        ],
      },
      { path: '/release-management', icon: <CloudUploadOutlined />, name: '发布件管理' },
      { path: '/contributor-board', icon: <CodeOutlined />, name: '贡献者分析', access: 'super_admin' },
    ],
  },
  {
    key: 'quality',
    icon: <SafetyCertificateOutlined />,
    name: '质量与模型',
    children: [
      { path: '/test-board', icon: <DashboardOutlined />, name: '测试质量' },
      { path: '/models', icon: <ExperimentOutlined />, name: '模型验证' },
      { path: '/upstream-test', icon: <DeploymentUnitOutlined />, name: '上游测试' },
      { path: '/issue-board', icon: <BugOutlined />, name: 'Issue 看板' },
      { path: '/code-metrics', icon: <CodeOutlined />, name: '代码健康' },
    ],
  },
  {
    key: 'operations',
    icon: <CloudServerOutlined />,
    name: '资源与响应',
    children: [
      { path: '/resources', icon: <CloudServerOutlined />, name: '算力资源' },
      { path: '/alert-rules', icon: <BellOutlined />, name: '告警规则' },
      { path: '/issue-diagnosis', icon: <SearchOutlined />, name: 'AI 问题定位' },
      ...(import.meta.env.DEV
        ? [{ path: '/logs', icon: <ReadOutlined />, name: '日志中心' }]
        : []),
    ],
  },
  {
    key: 'management',
    icon: <SettingOutlined />,
    name: '管理中心',
    access: 'admin',
    children: [
      { path: '/user-stats', icon: <BarChartOutlined />, name: '用户统计' },
      {
        path: '/admin', icon: <SettingOutlined />, name: '系统配置',
        details: {
          '/admin/ci-board-config': 'CI 看板配置',
          '/admin/model-board-config': '模型看板配置',
          '/admin/project-board-config': '项目看板配置',
          '/admin/resource-dashboard-config': '资源看板配置',
        },
      },
      { path: '/admin/github-operations', wide: 'page', icon: <GithubOutlined />, name: 'GitHub 操作记录' },
      { path: '/admin/notifications', icon: <NotificationOutlined />, name: '通知服务' },
      { path: '/admin/daily-report', icon: <SendOutlined />, name: '每日运行报告' },
    ],
  },
]

export function getNavigation(role?: string): NavItem[] {
  function visible(items: NavItem[]): NavItem[] {
    return items
      .filter(item => !item.access || role === 'super_admin' || role === item.access)
      .map(item => ({
        ...item,
        key: item.key ?? item.path,
        children: item.children && visible(item.children),
      }))
  }
  return visible(navigation)
}

export function getFirstLeafPath(item: NavItem): string | undefined {
  if (!item.children?.length) return item.path
  for (const child of item.children) {
    const target = getFirstLeafPath(child)
    if (target) return target
  }
  return item.path
}

export function getSectionMenu(items: NavItem[], sectionKey: string): NavItem[] {
  return items.find(item => item.key === sectionKey)?.children ?? []
}

export function getPageContext(items: NavItem[], pathname: string) {
  let match = {
    key: '/',
    sectionKey: '/',
    sectionName: '运营总览',
    wide: false,
    parents: [] as string[],
    titles: ['运营总览'],
  }
  let length = 0
  function visit(nodes: NavItem[], parents: string[], titles: string[], topSection?: { key: string; name: string }) {
    for (const item of nodes) {
      const key = item.key!
      const name = item.name!
      const section = topSection ?? { key, name }
      for (const [path, title] of Object.entries({ ...(item.path && { [item.path]: name }), ...item.details })) {
        if (path.length > length && (pathname === path || pathname.startsWith(path + '/'))) {
          length = path.length
          const wide = item.wide === 'section' || (item.wide === 'page' && pathname.replace(/\/+$/, '') === path)
          match = {
            key,
            sectionKey: section.key,
            sectionName: section.name,
            wide,
            parents,
            titles: [...titles, title],
          }
        }
      }
      if (item.children) visit(item.children, titles.length ? [...parents, key] : parents, [...titles, name], section)
    }
  }
  if (pathname !== '/') visit(items, [], [])
  return match
}

export function getDrawerItems(items: NavItem[], top = true): NonNullable<MenuProps['items']> {
  return items.map(({ key, icon, name, children }) => {
    const item = { key: key!, icon, label: name }
    if (!children) return item
    const nested = getDrawerItems(children, false)
    return top ? { ...item, type: 'group', children: nested } : { ...item, children: nested }
  })
}
