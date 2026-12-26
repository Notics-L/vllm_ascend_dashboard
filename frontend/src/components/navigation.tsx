import type { MenuDataItem } from '@ant-design/pro-components'
import type { MenuProps } from 'antd'
import {
  AppstoreOutlined,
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
  TeamOutlined,
} from '@ant-design/icons'

export type NavItem = MenuDataItem & {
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
          { path: '/ci/config', name: '配置' },
          { path: '/ci/daily-report', name: '综合报告' },
          { path: '/ci/nightly-cases', name: 'Nightly 用例' },
          {
            path: '/ci/workflow-status',
            name: 'Workflow 状态',
            details: {
              '/ci/runs': 'Workflow 运行详情',
              '/ci/jobs': 'Job 详情',
            },
          },
          { path: '/ci/daily-failure', name: '每日失败追踪' },
          { path: '/ci/agent-evaluation', name: 'Agent 评价' },
        ],
      },
      { path: '/runners', icon: <DeploymentUnitOutlined />, name: 'Runner 管理' },
      {
        path: '/workflow-actions',
        icon: <PlayCircleOutlined />,
        name: 'Actions',
        children: [
          { path: '/workflow-actions/commands', name: '命令触发' },
          { path: '/workflow-actions/logs', name: '操作日志' },
        ],
      },
      {
        key: 'images',
        icon: <ContainerOutlined />,
        name: 'Workflow',
        children: [
          { path: '/image-build', name: '镜像构建' },
          { path: '/image-build-monitor', name: '定时监控' },
        ],
      },
      {
        path: '/daily-pipeline',
        icon: <ScheduleOutlined />,
        name: 'Daily 流水线',
        children: [
          { path: '/daily-pipeline/overview', name: '概览' },
          { path: '/daily-pipeline/configuration', name: '配置' },
          { path: '/daily-pipeline/cases', name: 'Daily 用例' },
          { path: '/daily-pipeline/collection', name: '流水线采集' },
          {
            path: '/daily-pipeline/issue-tracking', name: '问题跟踪',
            details: { '/daily-pipeline/processing-progress': '处理进展' },
          },
          { path: '/daily-pipeline/agent-evaluation', name: 'Agent 评价' },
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
      {
        key: 'admin-iam',
        icon: <TeamOutlined />,
        name: '用户与权限',
        children: [
          { path: '/admin/users', name: '用户管理', access: 'super_admin' },
          { path: '/admin/users/permissions', name: '权限与授权' },
          { path: '/admin/users/stats', name: '使用统计' },
        ],
      },
      {
        key: 'admin-boards',
        icon: <AppstoreOutlined />,
        name: '看板配置',
        children: [
          { path: '/admin/project-board-config', name: '项目看板配置' },
          { path: '/admin/ci-board-config', name: 'CI 看板配置' },
          { path: '/admin/model-board-config', name: '模型看板配置' },
          { path: '/admin/resource-dashboard-config', name: '资源看板配置' },
        ],
      },
      { path: '/admin/system', icon: <SettingOutlined />, name: '系统配置', access: 'super_admin' },
      { path: '/admin/notifications', icon: <NotificationOutlined />, name: '通知服务' },
      { path: '/admin/daily-report', icon: <SendOutlined />, name: '运行日报推送' },
      { path: '/admin/github-operations', icon: <GithubOutlined />, name: 'GitHub 操作记录' },
    ],
  },
]

export interface PageContext {
  key: string
  sectionKey: string
  sectionName: string
  parents: string[]
  titles: string[]
  isDetail: boolean
}

export function filterNavigationItems(items: NavItem[], role?: string): NavItem[] {
  const result: NavItem[] = []
  for (const item of items) {
    if (item.access && role !== 'super_admin' && role !== item.access) {
      continue
    }
    if (item.children) {
      const filteredChildren = filterNavigationItems(item.children, role)
      if (filteredChildren.length === 0) {
        continue
      }
      result.push({
        ...item,
        key: item.key ?? item.path,
        children: filteredChildren,
      })
    } else {
      result.push({
        ...item,
        key: item.key ?? item.path,
      })
    }
  }
  return result
}

export function getNavigation(role?: string): NavItem[] {
  return filterNavigationItems(navigation, role)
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

export function getPageContext(items: NavItem[], pathname: string): PageContext {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/'
  let match: PageContext = {
    key: '/',
    sectionKey: '/',
    sectionName: '运营总览',
    parents: [],
    titles: ['运营总览'],
    isDetail: false,
  }
  let length = 0
  function visit(nodes: NavItem[], parents: string[], titles: string[], topSection?: { key: string; name: string }) {
    for (const item of nodes) {
      const key = item.key!
      const name = item.name!
      const section = topSection ?? { key, name }
      const candidates: Array<readonly [string, string, boolean]> = []
      if (item.path) {
        candidates.push([item.path, name, false])
      }
      if (item.details) {
        for (const [detailPath, detailTitle] of Object.entries(item.details)) {
          candidates.push([detailPath, detailTitle, true])
        }
      }
      for (const [path, title, isDetail] of candidates) {
        if (path.length > length && (normalizedPath === path || normalizedPath.startsWith(path + '/'))) {
          length = path.length
          match = {
            key,
            sectionKey: section.key,
            sectionName: section.name,
            parents,
            titles: [...titles, title],
            isDetail,
          }
        }
      }
      if (item.children) visit(item.children, titles.length ? [...parents, key] : parents, [...titles, name], section)
    }
  }
  if (normalizedPath !== '/') visit(items, [], [])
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
