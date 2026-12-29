import { useMemo, useState } from 'react'
import { Button, Checkbox, Empty, Flex, Input, Segmented, Select, Tag } from 'antd'
import {
  AppstoreOutlined, CloudServerOutlined, DashboardOutlined, RightOutlined, RocketOutlined,
  SafetyCertificateOutlined, SearchOutlined, SettingOutlined,
} from '@ant-design/icons'
import type { Permission } from '../../services/iam'
import { canDelegate, changeSelection } from './selection'
import { groupPermissions, pageAccess, permissionLabel, permissionRows, updateAutomatic } from './permissionGroups'
import './PermissionCenter.css'

const icons = new Map([
  ['all', <AppstoreOutlined />], ['/', <DashboardOutlined />], ['delivery', <RocketOutlined />],
  ['quality', <SafetyCertificateOutlined />], ['operations', <CloudServerOutlined />], ['management', <SettingOutlined />],
])

interface Props {
  catalog: Permission[]
  baseRole?: string
  value?: string[]
  original?: string[]
  onChange?: (codes: string[]) => void
  automatic?: ReadonlySet<string>
  onAutomaticChange?: (codes: Set<string>) => void
  sources?: Map<string, string[]>
  id?: string
  initialSection?: string
}

export default function PermissionList({
  catalog, baseRole, value = [], original = [], onChange, automatic, onAutomaticChange, sources, id,
  initialSection = 'all',
}: Props) {
  const [section, setSection] = useState(initialSection)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState('')
  const pages = useMemo(() => groupPermissions(catalog), [catalog])
  const names = useMemo(() => new Map(catalog.map(item => [item.code, item.name])), [catalog])
  const selected = new Set(value)
  const baseline = new Set(original)
  const changed = (code: string) => selected.has(code) !== baseline.has(code)
  const needle = search.trim().toLowerCase()
  const eligible = pages.map(page => ({
    ...page,
    items: page.items.filter(item => onChange ? canDelegate(item, baseRole) : selected.has(item.code)),
  })).filter(page => page.items.length)
  const sections = new Map([['all', { label: '全部模块', granted: 0, total: 0 }]])
  let changes = 0
  const matches = eligible.flatMap(page => {
    const access = pageAccess(page, selected)
    const granted = page.items.filter(item => selected.has(item.code))
    const diff = page.items.filter(item => changed(item.code)).length
    changes += diff
    if (!sections.has(page.sectionKey)) sections.set(page.sectionKey, { label: page.sectionName, granted: 0, total: 0 })
    for (const key of ['all', page.sectionKey]) {
      const entry = sections.get(key)!
      entry.total += page.paths.length
      if (access) entry.granted += page.full && selected.has(page.full) ? page.paths.length : 1
    }
    if (section !== 'all' && section !== page.sectionKey) return []
    const items = page.items.filter(item => {
      if (filter === 'granted' && !selected.has(item.code)) return false
      if (filter === 'changes' && !changed(item.code)) return false
      return !needle || [page.label, page.sectionName, item.feature, item.name, item.code, item.description,
        permissionLabel(page, item)].some(text => text.toLowerCase().includes(needle))
    })
    return items.length ? [{ page, access, granted, diff, items }] : []
  })

  const toggle = (codes: string[], checked: boolean) => {
    if (!onChange) return
    const explicit = new Set(codes)
    const next = changeSelection(catalog, value, codes, checked, baseRole, automatic)
    const after = new Set(next)
    onAutomaticChange?.(updateAutomatic(automatic ?? new Set(), baseline, selected, after, explicit))
    const linked = (checked ? next : value).filter(key => !explicit.has(key) && after.has(key) !== selected.has(key))
    setNotice(linked.length ? (checked ? '已自动补选：' : '已连带移除：') +
      linked.map(key => names.get(key) ?? key).join('、') : '')
    onChange(next)
  }

  const chooseSection = (key: string) => {
    setSection(key)
    setExpanded({})
  }
  const summary = sections.get('all')!
  const searching = needle !== '' || filter === 'changes'
  return (
    <div className="iam-permissions">
      <div className="iam-tools">
        <Input id={id} allowClear prefix={<SearchOutlined />} aria-label="搜索权限"
          placeholder="搜索页面、操作或权限编码" value={search}
          onChange={event => { setSearch(event.target.value); chooseSection('all') }} />
        {onChange && (
          <Segmented aria-label="筛选权限" value={filter} options={[
            { label: '全部', value: 'all' }, { label: '已授权', value: 'granted' },
            { label: '有变更 ' + changes, value: 'changes' },
          ]} onChange={key => {
            setFilter(key)
            setExpanded({})
            if (key === 'changes') {
              // Include dependencies outside the page/module that initiated the edit.
              setSection('all')
              setSearch('')
            }
          }} />
        )}
        <span className="iam-total">共 {summary.granted} 个页面 · {value.length} 项权限</span>
      </div>
      <Select className="iam-mobile-section" aria-label="选择模块" value={section} onChange={chooseSection}
        options={Array.from(sections, ([key, info]) => ({
          value: key, label: info.label + ' · ' + info.granted + (onChange ? '/' + info.total : '') + ' 个页面',
        }))} />
      <div className={'iam-browser' + (onChange ? '' : ' iam-browser--view')}>
        <nav aria-label="按模块筛选" className="iam-modules">
          {Array.from(sections, ([key, info]) => (
            <button type="button" key={key} aria-pressed={section === key} onClick={() => chooseSection(key)}>
              {icons.get(key) ?? <AppstoreOutlined />}
              <span>{info.label}</span>
              <small>{info.granted}{onChange && '/' + info.total}</small>
            </button>
          ))}
        </nav>
        <div className="iam-pages" key={JSON.stringify([section, filter, search])}
          tabIndex={0} aria-label="权限清单" role="region">
          {!matches.length && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={!eligible.length ? '暂无业务权限' : filter === 'changes' && !changes ? '暂无变更' : '没有符合条件的权限'}>
              {!!eligible.length && <Button size="small" onClick={() => {
                setSearch(''); chooseSection('all'); setFilter('all')
              }}>清除筛选</Button>}
            </Empty>
          )}
          {matches.map(({ page, access, granted, diff, items }, index) => {
            const open = expanded[page.path] ?? searching
            const targets = items.map(item => item.code)
            const picked = targets.filter(code => selected.has(code)).length
            const filtered = items.length !== page.items.length
            const extra = granted.filter(item => item.code !== page.full && item.code !== page.summary)
            const dual = page.full && page.summary && selected.has(page.full) && selected.has(page.summary)
            return (
              <section key={page.path} className="iam-page">
                {section === 'all' && matches[index - 1]?.page.sectionKey !== page.sectionKey &&
                  <h3 className="iam-section-title">{page.sectionName}</h3>}
                <div className="iam-page-header" data-expanded={open}>
                  <button type="button" className="iam-page-toggle" aria-expanded={open}
                    onClick={() => setExpanded(prev => ({ ...prev, [page.path]: !open }))}>
                    <RightOutlined rotate={open ? 90 : 0} />
                    <span className="iam-page-title">{page.label}</span>
                    {onChange && diff > 0 && <span className="iam-changed">{diff} 项变更</span>}
                    {!open && extra.length > 0 &&
                      <span className="iam-extras">{extra.length <= 2 ? extra.map(p => p.name).join('、') : '+' + extra.length + ' 项权限'}</span>}
                    <span className={'iam-access' + (access ? ' iam-access--granted' : '')}>{access ?? (granted.length ? '已授权' : '未开放')}</span>
                    <span className="iam-count">{granted.length}{onChange ? ' / ' + page.items.length : ' 项'}</span>
                  </button>
                  {onChange && (
                    <Checkbox className="iam-page-select"
                      aria-label={`全选${page.label}的${filtered ? '筛选结果' : '权限'}（${targets.length} 项）`}
                      checked={picked === targets.length} indeterminate={picked > 0 && picked < targets.length}
                      onChange={event => toggle(targets, event.target.checked)}>
                      {filtered ? `全选结果 (${targets.length})` : '全选'}
                    </Checkbox>
                  )}
                </div>
                {open && (
                  <div className="iam-details">
                    {page.paths.length > 1 && <div className="iam-note">以上 {page.paths.length} 个页面共用查看权限，不能单独开关。</div>}
                    {dual && <div className="iam-note">同时拥有两种查看权限，实际显示完整页面。</div>}
                    {Array.from(permissionRows({ ...page, items }), ([kind, entries]) => (
                      <div className="iam-group" key={kind}>
                        <div className="iam-kind">{kind}</div>
                        <div>
                          {entries.map(item => {
                            const { code } = item
                            const extraRead = kind === '专项查看'
                            const source = sources?.get(code)
                            const checked = selected.has(code)
                            const content = (
                              <span className="iam-grant">
                                <Flex component="span" wrap gap={6} align="center">
                                  <strong>{permissionLabel(page, item)}</strong>
                                  {onChange && changed(code) && (
                                    <Tag color={checked ? 'blue' : 'red'}>{automatic?.has(code)
                                      ? checked ? '自动补选' : '连带移除'
                                      : checked ? '新增' : '移除'}</Tag>
                                  )}
                                  {onChange && (extraRead || item.level === 'D') && code !== page.summary && <Tag color="gold">单独授权</Tag>}
                                  {onChange && item.level === 'M' && <Tag color="blue">运维</Tag>}
                                  <code>{code}</code>
                                </Flex>
                                <span>{item.description}</span>
                                {item.requires.length > 0 && <span>依赖：{item.requires.map(key => names.get(key) ?? key).join('、')}</span>}
                                {!!source?.length && <span>来源：{source.join('、')}</span>}
                              </span>
                            )
                            return onChange ? (
                              <Checkbox key={code} checked={checked} onChange={event => toggle([code], event.target.checked)}>
                                {content}
                              </Checkbox>
                            ) : <div key={code}>{content}</div>
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      </div>
      {onChange && <div className="iam-note" role="status">
        {notice || '勾选操作会自动补选依赖权限；取消依赖会连带移除相关操作。'}
      </div>}
    </div>
  )
}
