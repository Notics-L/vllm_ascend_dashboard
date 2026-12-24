import { useQueryClient } from '@tanstack/react-query'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Avatar,
  Breadcrumb,
  Button,
  ConfigProvider,
  Drawer,
  Dropdown,
  Menu,
  Space,
  Spin,
  Tooltip,
  message,
} from 'antd'
import {
  AlertOutlined,
  DownOutlined,
  LockOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  RightOutlined,
} from '@ant-design/icons'
import { ProLayout } from '@ant-design/pro-components'
import {
  getDrawerItems,
  getFirstLeafPath,
  getNavigation,
  getPageContext,
  getSectionMenu,
  type NavItem,
} from './navigation'
import type { MenuProps } from 'antd'
import { logout } from '../services/auth'
import { useCurrentUser } from '../hooks/useCurrentUser'
import BrandMark from './BrandMark'
import ChangePasswordModal from './ChangePasswordModal'
import AppearanceSettings from './AppearanceSettings'
import { useAppearance, workspaceTheme } from './appearance'
import './Layout.css'

const submenuChevron = <RightOutlined className="app-submenu-chevron" aria-hidden />
const HEADER_HEIGHT = 60

// Refetch only the active data queries for a reselected Daily submenu.
const dailyMenuQueries: Record<string, readonly string[]> = {
  '/daily-pipeline/configuration': ['trigger-config', 'cases', 'schedule-preview', 'failure-notification-config', 'notification-records', 'analysis-model'],
  '/daily-pipeline/cases': ['cases'],
  '/daily-pipeline/collection': ['collection-runs'],
  '/daily-pipeline/issue-tracking': ['failed-cases', 'issues'],
  '/daily-pipeline/agent-evaluation': ['agent-evaluation'],
}

function Layout() {
  const [settings, setSettings] = useAppearance()
  const theme = useMemo(() => workspaceTheme(settings), [settings])
  return (
    <ConfigProvider theme={theme}>
      <Workspace settings={settings} onChange={setSettings} />
    </ConfigProvider>
  )
}

function Workspace({ settings, onChange }: React.ComponentProps<typeof AppearanceSettings>) {
  const [changePasswordModalOpen, setChangePasswordModalOpen] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('navigation_collapsed') === 'true')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const location = useLocation()
  const { data: currentUser } = useCurrentUser()

  useEffect(() => {
    localStorage.setItem('navigation_collapsed', String(collapsed))
  }, [collapsed])

  const role = currentUser?.role
  const navigation = useMemo(() => getNavigation(role), [role])
  const page = useMemo(() => getPageContext(navigation, location.pathname), [navigation, location.pathname])
  const activeSection = useMemo(
    () => navigation.find(item => item.key === page.sectionKey),
    [navigation, page.sectionKey],
  )
  const sectionMenu = useMemo(
    () => getSectionMenu(navigation, page.sectionKey),
    [navigation, page.sectionKey],
  )
  const hasSider = sectionMenu.length > 0

  // Remember the last visited route inside each top-level domain during the session.
  const lastPathBySection = useRef<Record<string, string>>({})
  useEffect(() => {
    lastPathBySection.current[page.sectionKey] = `${location.pathname}${location.search}`
  }, [page.sectionKey, location.pathname, location.search])

  // Keep active submenus expanded when navigating across sections or deep routes.
  const [openKeys, setOpenKeys] = useState<string[]>(() => page.parents)
  const prevSectionRef = useRef(page.sectionKey)
  useEffect(() => {
    if (prevSectionRef.current !== page.sectionKey) {
      prevSectionRef.current = page.sectionKey
      setOpenKeys(page.parents)
      return
    }
    if (page.parents.length > 0) {
      setOpenKeys(prev => {
        const merged = Array.from(new Set([...prev, ...page.parents]))
        return merged.length === prev.length ? prev : merged
      })
    }
  }, [page.sectionKey, page.parents])

  const breadcrumbItems = page.titles.map(title => ({ title }))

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

  const handleSectionClick = (section: NavItem) => {
    const sectionKey = section.key!
    if (sectionKey === page.sectionKey) return
    const remembered = lastPathBySection.current[sectionKey]
    const target = remembered || getFirstLeafPath(section)
    if (target) navigate(target)
  }

  return (
    <ProLayout
      className={hasSider ? 'app-shell app-shell-mix' : 'app-shell app-shell-mix app-shell-no-sider'}
      layout="mix"
      navTheme={settings.navTheme}
      colorPrimary={settings.colorPrimary}
      fixedHeader
      fixSiderbar={false}
      title="vLLM Ascend"
      pageTitleRender={false}
      location={{ pathname: location.pathname }}
      disableMobile
      breakpoint={false}
      siderWidth={settings.siderWidth}
      collapsed={collapsed}
      onCollapse={setCollapsed}
      collapsedButtonRender={false}
      token={{
        bgLayout: 'transparent',
        header: {
          heightLayoutHeader: HEADER_HEIGHT,
          colorBgHeader: 'transparent',
        },
        sider: {
          colorMenuBackground: 'transparent',
          paddingInlineLayoutMenu: 0,
          paddingBlockLayoutMenu: 0,
        },
      }}
      contentStyle={{ padding: 0 }}
      menu={{ type: 'sub', locale: false }}
      menuDataRender={() => sectionMenu}
      menuRender={hasSider ? undefined : false}
      menuExtraRender={() =>
        !collapsed && activeSection ? (
          <div className="app-sider-section-header">
            {activeSection.icon && (
              <span className="app-sider-section-icon" aria-hidden>
                {activeSection.icon}
              </span>
            )}
            <span className="app-sider-section-name">{activeSection.name}</span>
          </div>
        ) : null
      }
      menuContentRender={(_, menu) => (
        <nav className="app-nav" aria-label={activeSection?.name || '子导航'}>
          {menu}
        </nav>
      )}
      menuProps={{
        theme: settings.navTheme === 'realDark' ? 'dark' : 'light',
        onClick: handleNavigate,
        selectedKeys: [page.key],
        openKeys: collapsed ? undefined : openKeys,
        onOpenChange: keys => setOpenKeys(keys as string[]),
        expandIcon: submenuChevron,
      }}
      menuFooterRender={() => (
        <div className="app-sider-footer">
          <Tooltip title={collapsed ? '展开导航' : null} placement="right">
            <Button
              type="text"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setCollapsed((value) => !value)}
              className="sider-collapse-button"
              aria-label={collapsed ? '展开导航' : '收起导航'}
              aria-expanded={!collapsed}
            >
              {!collapsed && '收起导航'}
            </Button>
          </Tooltip>
        </div>
      )}
      headerRender={() => (
        <div className="app-header">
          <a className="skip-link" href="#main-content">跳到主要内容</a>
          <div className="app-header-left">
            <Button
              type="text"
              icon={<MenuOutlined />}
              onClick={() => setMobileMenuOpen(true)}
              className="mobile-menu-toggle"
              aria-label="打开导航菜单"
            />
            <button
              type="button"
              className="app-header-brand"
              onClick={() => navigate('/')}
              aria-label="返回运营总览"
            >
              <BrandMark title="vLLM Ascend" />
            </button>
            <span className="app-header-divider" aria-hidden />
            <nav className="app-top-nav" aria-label="一级模块导航">
              {navigation.map(section => {
                const active = section.key === page.sectionKey
                return (
                  <button
                    key={section.key}
                    type="button"
                    className={active ? 'app-top-nav-item is-active' : 'app-top-nav-item'}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleSectionClick(section)}
                  >
                    {section.icon && (
                      <span className="app-top-nav-icon" aria-hidden>
                        {section.icon}
                      </span>
                    )}
                    <span>{section.name}</span>
                  </button>
                )
              })}
            </nav>
          </div>

          <Space className="app-header-actions" size={8}>
            <Tooltip title="进入 AI 问题定位">
              <Button
                icon={<AlertOutlined />}
                onClick={() => navigate('/issue-diagnosis')}
                className="header-action-button"
                aria-label="进入 AI 问题定位"
              >
                <span className="diagnosis-label">快速诊断</span>
              </Button>
            </Tooltip>
            <AppearanceSettings settings={settings} onChange={onChange} />
            <Dropdown menu={{ items: userMenuItems }} placement="bottomRight" arrow>
              <Button type="text" className="user-menu-trigger" aria-label="打开用户菜单">
                <Avatar size={28} className="user-avatar">
                  {(currentUser?.username || 'U').charAt(0).toUpperCase()}
                </Avatar>
                <span className="user-copy">
                  <strong>{currentUser?.username || '用户'}</strong>
                  <span>{roleLabel[currentUser?.role || 'user'] || currentUser?.role}</span>
                </span>
                <DownOutlined className="user-menu-chevron" />
              </Button>
            </Dropdown>
          </Space>
        </div>
      )}
    >
      <div id="main-content" className={page.wide ? 'app-content app-content-wide' : 'app-content'}>
        {page.key !== '/' && (
          <div className="page-context">
            <Breadcrumb items={breadcrumbItems} />
          </div>
        )}
        <Suspense
          fallback={
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 260 }}>
              <Spin size="large" />
            </div>
          }
        >
          <Outlet />
        </Suspense>
      </div>

      <Drawer
        title={<span className="drawer-title">vLLM Ascend · 导航</span>}
        placement="left"
        width={304}
        onClose={() => setMobileMenuOpen(false)}
        open={mobileMenuOpen}
        rootClassName="app-mobile-drawer"
      >
        <Menu
          className="app-menu"
          theme={settings.navTheme === 'realDark' ? 'dark' : 'light'}
          mode="inline"
          key={page.key}
          defaultOpenKeys={page.parents}
          expandIcon={submenuChevron}
          selectedKeys={[page.key]}
          items={getDrawerItems(navigation)}
          onClick={handleNavigate}
        />
      </Drawer>

      <ChangePasswordModal
        open={changePasswordModalOpen}
        onClose={() => setChangePasswordModalOpen(false)}
        onSuccess={() => {}}
      />
    </ProLayout>
  )
}

export default Layout
