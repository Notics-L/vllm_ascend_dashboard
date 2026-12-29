import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App as AntdApp } from 'antd'
import UserManagement from './UserManagement'
import type { User } from '../services/users'

function makeUsers(): User[] {
  const list: User[] = []
  let id = 1
  for (let i = 1; i <= 12; i += 1) {
    list.push({
      id: id++,
      username: `super_${i}`,
      email: `super_${i}@example.invalid`,
      role: 'super_admin',
      is_active: i <= 9,
      created_at: `2026-03-${String(10 + i).padStart(2, '0')}T08:00:00Z`,
    })
  }
  for (let i = 1; i <= 21; i += 1) {
    list.push({
      id: id++,
      username: `ops_admin_${i}`,
      email: `ops_admin_${i}@example.invalid`,
      role: 'admin',
      is_active: true,
      created_at: `2026-04-${String(i).padStart(2, '0')}T08:00:00Z`,
    })
  }
  for (let i = 1; i <= 30; i += 1) {
    list.push({
      id: id++,
      username: `member_${i}`,
      email: null,
      role: 'user',
      is_active: true,
      created_at: `2026-05-${String(i).padStart(2, '0')}T08:00:00Z`,
    })
  }
  return list
}

function renderPage(initialUrl: string, users: User[]) {
  const client = new QueryClient()
  client.setQueryData(['current-user'], users[0])
  client.setQueryData(['users'], users)
  client.setQueryData(['workflow-action-admin-permissions'], [])
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={[initialUrl]}>
          <UserManagement />
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  )
}

describe('UserManagement role filter & pagination', () => {
  const users = makeUsers()

  it('filters strictly to role=admin (21 admins) and renders page 1 with 20 rows', () => {
    const html = renderPage('/admin/users?role=admin', users)
    expect(html).toContain('共 21 位成员')
    expect(html).toContain('ops_admin_21')
    expect(html).not.toContain('super_1')
    expect(html).not.toContain('member_1')
    // Active pagination page must be 1
    expect(html).toMatch(/ant-pagination-item-1[^"]*ant-pagination-item-active/)
  })

  it('filters strictly to role=super_admin (12 super admins) without mixing ordinary admins', () => {
    const html = renderPage('/admin/users?role=super_admin', users)
    expect(html).toContain('共 12 位成员')
    expect(html).toContain('super_1')
    expect(html).toContain('super_12')
    expect(html).not.toContain('ops_admin_1')
  })

  it('filters role=admins to include both super_admin and admin (33 total)', () => {
    const html = renderPage('/admin/users?role=admins', users)
    expect(html).toContain('共 33 位成员')
    expect(html).not.toContain('member_1')
  })
})
