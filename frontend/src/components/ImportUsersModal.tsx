import { useMemo, useState } from 'react'
import type { Key } from 'react'
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Result,
  Segmented,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  CheckCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FileExcelOutlined,
  InboxOutlined,
  KeyOutlined,
  ReloadOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import {
  executeUsersImport,
  parseUsersImportFile,
  previewUsersImport,
} from '../services/users'
import type {
  UserImportExecuteResult,
  UserImportParseResult,
  UserImportPreviewResult,
  UserImportPreviewRow,
  UserImportRequest,
  UserImportRow,
} from '../services/users'
import { responseErrorText } from '../utils/requestError'

const { Dragger } = Upload
const { Text } = Typography

export interface ImportUsersModalProps {
  open: boolean
  onClose: () => void
  onImported?: () => void
  onSuccess?: () => void
}

interface RowOverride {
  password?: string
  role?: string
}

interface ConfigValues {
  usernameColumn?: string
  emailColumn?: string
  defaultPassword: string
  defaultRole: 'user' | 'admin'
  lowercase: boolean
  removeSpaces: boolean
  removeSpecial: boolean
}

type StatusFilter = 'all' | 'ok' | 'update' | 'renamed' | 'invalid'

const ROLE_LABEL_MAP: Record<string, string> = {
  user: '社区成员',
  admin: '管理员',
  super_admin: '超级管理员',
}

const BULK_ROLE_OPTIONS: Array<{ value: 'user' | 'admin'; label: string }> = [
  { value: 'user', label: '社区成员' },
  { value: 'admin', label: '管理员' },
]

const INITIAL_CONFIG: ConfigValues = {
  usernameColumn: undefined,
  emailColumn: undefined,
  defaultPassword: '',
  defaultRole: 'user',
  lowercase: true,
  removeSpaces: true,
  removeSpecial: true,
}

function generateStrongPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghjkmnpqrstuvwxyz'
  const digits = '23456789'
  const symbols = '!@#$%&*'
  const all = upper + lower + digits + symbols

  const pick = (chars: string): string => {
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      const buf = new Uint32Array(1)
      window.crypto.getRandomValues(buf)
      return chars[buf[0] % chars.length]
    }
    return chars[Math.floor(Math.random() * chars.length)]
  }

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)]
  while (chars.length < length) {
    chars.push(pick(all))
  }

  for (let i = chars.length - 1; i > 0; i -= 1) {
    let j = Math.floor(Math.random() * (i + 1))
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      const buf = new Uint32Array(1)
      window.crypto.getRandomValues(buf)
      j = buf[0] % (i + 1)
    }
    const tmp = chars[i]
    chars[i] = chars[j]
    chars[j] = tmp
  }
  return chars.join('')
}

function evaluatePasswordStrength(password: string): { label: string; color: string } | null {
  if (!password) return null
  if (password.length < 6) return { label: '过短（至少 6 位）', color: 'error' }
  let score = 0
  if (password.length >= 8) score += 1
  if (password.length >= 12) score += 1
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1
  if (/\d/.test(password)) score += 1
  if (/[^a-zA-Z0-9]/.test(password)) score += 1
  if (score >= 4) return { label: '强度：强', color: 'success' }
  if (score >= 2) return { label: '强度：中', color: 'warning' }
  return { label: '强度：弱（建议使用大小写+数字+符号）', color: 'error' }
}

function previewNormalizeSample(
  raw: string,
  rules: { lowercase: boolean; removeSpaces: boolean; removeSpecial: boolean },
): string {
  let value = raw.trim()
  if (rules.removeSpaces) value = value.replace(/\s+/g, '')
  if (rules.lowercase) value = value.toLowerCase()
  if (rules.removeSpecial) value = value.replace(/[^a-zA-Z0-9_-]/g, '')
  return value.replace(/^[-_]+|[-_]+$/g, '').slice(0, 45)
}

function csvCell(value: string | number): string {
  const text = String(value ?? '')
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildImportTemplateXlsx(headers: string[], rows: string[][]): Blob {
  const colName = (idx: number) => String.fromCharCode(65 + idx)
  const renderRow = (rowNum: number, values: string[]) =>
    `<row r="${rowNum}">${values
      .map(
        (val, colIdx) =>
          `<c r="${colName(colIdx)}${rowNum}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(val)}</t></is></c>`,
      )
      .join('')}</row>`

  const colsXml = headers
    .map((_, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${idx === 0 ? 22 : 32}" customWidth="1"/>`)
    .join('')

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<cols>${colsXml}</cols><sheetData>` +
    renderRow(1, headers) +
    rows.map((r, i) => renderRow(i + 2, r)).join('') +
    `</sheetData></worksheet>`

  const files = [
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `</Types>`,
    },
    {
      name: '_rels/.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="成员导入模板" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `</Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]

  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const file of files) {
    const nameBytes = encoder.encode(file.name)
    const dataBytes = encoder.encode(file.content)
    const checksum = crc32(dataBytes)

    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint32(14, checksum, true)
    lv.setUint32(18, dataBytes.length, true)
    lv.setUint32(22, dataBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    localParts.push(local, dataBytes)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint32(16, checksum, true)
    cv.setUint32(20, dataBytes.length, true)
    cv.setUint32(24, dataBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.length + dataBytes.length
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const parts = [...localParts, ...centralParts, eocd]
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const archive = new Uint8Array(total)
  let pos = 0
  for (const part of parts) {
    archive.set(part, pos)
    pos += part.length
  }

  return new Blob([archive], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

function ImportUsersModal({ open, onClose, onImported, onSuccess }: ImportUsersModalProps) {
  const { message, modal } = App.useApp()
  const queryClient = useQueryClient()
  const [configForm] = Form.useForm<ConfigValues>()

  const [step, setStep] = useState(0)
  const [fileName, setFileName] = useState('')
  const [parseResult, setParseResult] = useState<UserImportParseResult | null>(null)
  const [parsing, setParsing] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [importing, setImporting] = useState(false)

  const [config, setConfig] = useState<ConfigValues>(INITIAL_CONFIG)
  const [overrides, setOverrides] = useState<Record<number, RowOverride>>({})
  const [overrideRole, setOverrideRole] = useState<'user' | 'admin' | undefined>()
  const [overridePassword, setOverridePassword] = useState('')
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([])

  const [preview, setPreview] = useState<UserImportPreviewResult | null>(null)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [previewSearch, setPreviewSearch] = useState('')
  const [revealAllPasswords, setRevealAllPasswords] = useState(false)
  const [revealedRows, setRevealedRows] = useState<Set<number>>(() => new Set())
  const [executeResult, setExecuteResult] = useState<UserImportExecuteResult | null>(null)

  const busy = parsing || previewing || importing
  const isDirty = parseResult !== null && executeResult === null

  const resetAll = () => {
    setStep(0)
    setFileName('')
    setParseResult(null)
    setParsing(false)
    setPreviewing(false)
    setImporting(false)
    setConfig(INITIAL_CONFIG)
    setOverrides({})
    setOverrideRole(undefined)
    setOverridePassword('')
    setSelectedRowKeys([])
    setPreview(null)
    setStatusFilter('all')
    setPreviewSearch('')
    setRevealAllPasswords(false)
    setRevealedRows(new Set())
    setExecuteResult(null)
  }

  const requestClose = () => {
    if (busy) return
    if (isDirty) {
      modal.confirm({
        title: '放弃当前导入进度？',
        content: '关闭后已上传的解析结果与列映射配置将会清空。',
        okText: '放弃并关闭',
        okButtonProps: { danger: true },
        cancelText: '继续导入',
        onOk: () => {
          onClose()
        },
      })
      return
    }
    onClose()
  }

  const buildPayload = (
    activeConfig: ConfigValues = config,
    activeOverrides: Record<number, RowOverride> = overrides,
  ): UserImportRequest => {
    const rows: UserImportRow[] =
      parseResult && activeConfig.usernameColumn
        ? parseResult.rows.map((row, index) => {
            const rowNumber = index + 1
            return {
              row_number: rowNumber,
              username_raw: String(row[activeConfig.usernameColumn!] ?? ''),
              email_raw: activeConfig.emailColumn
                ? String(row[activeConfig.emailColumn] ?? '')
                : '',
              password: activeOverrides[rowNumber]?.password,
              role: activeOverrides[rowNumber]?.role,
            }
          })
        : []

    return {
      rows,
      default_password: activeConfig.defaultPassword,
      default_role: activeConfig.defaultRole,
      username_rules: {
        lowercase: activeConfig.lowercase,
        remove_spaces: activeConfig.removeSpaces,
        remove_special: activeConfig.removeSpecial,
      },
    }
  }

  const handleDownloadTemplate = () => {
    try {
      const blob = buildImportTemplateXlsx(
        ['账号', '邮箱'],
        [
          ['zhangsan', 'zhangsan@example.com'],
          ['lisi', 'lisi@huawei.com'],
        ],
      )
      triggerDownload(blob, 'users_import_template.xlsx')
      message.success('已下载导入模板 (.xlsx)')
    } catch {
      message.error('模板生成失败，请重试')
    }
  }

  const handleParse = async (file: File) => {
    setParsing(true)
    try {
      const result = await parseUsersImportFile(file)
      const guessUsername = result.columns.find((c) => /姓名|名称|name|账号|用户/i.test(c))
      const guessEmail = result.columns.find((c) => /邮箱|email|mail/i.test(c))
      const nextConfig: ConfigValues = {
        ...INITIAL_CONFIG,
        usernameColumn: guessUsername,
        emailColumn: guessEmail,
      }
      setParseResult(result)
      setFileName(file.name)
      setConfig(nextConfig)
      setOverrides({})
      setSelectedRowKeys([])
      setPreview(null)
      setStatusFilter('all')
      setPreviewSearch('')
      setRevealAllPasswords(false)
      setRevealedRows(new Set())
      setExecuteResult(null)
      setStep(1)
      message.success(`已解析 ${result.total} 条记录`)
    } catch (error) {
      message.error(responseErrorText(error) || '文件解析失败，请确认文件格式为 .xlsx / .xlsm')
    } finally {
      setParsing(false)
    }
  }

  const handleGeneratePassword = () => {
    const pwd = generateStrongPassword(12)
    setConfig((prev) => ({ ...prev, defaultPassword: pwd }))
    configForm.setFieldValue('defaultPassword', pwd)
    setPreview(null)
    message.success('已生成 12 位强密码')
  }

  const handleCopyText = async (text: string, successTip: string) => {
    try {
      await navigator.clipboard.writeText(text)
      message.success(successTip)
    } catch {
      message.warning('复制失败，请手动选中复制')
    }
  }

  const runPreview = async (
    nextConfig: ConfigValues,
    nextOverrides: Record<number, RowOverride> = overrides,
    advanceStep = false,
  ) => {
    setPreviewing(true)
    try {
      const data = await previewUsersImport(buildPayload(nextConfig, nextOverrides))
      setPreview(data)
      if (advanceStep) {
        setStatusFilter('all')
        setPreviewSearch('')
        setRevealAllPasswords(false)
        setRevealedRows(new Set())
        setStep(2)
      }
    } catch (error) {
      message.error(responseErrorText(error) || '校验预览失败')
    } finally {
      setPreviewing(false)
    }
  }

  const handleStep2Next = async () => {
    try {
      const values = await configForm.validateFields()
      const merged: ConfigValues = {
        ...config,
        ...values,
        defaultRole: values.defaultRole === 'admin' ? 'admin' : 'user',
      }
      setConfig(merged)
      await runPreview(merged, overrides, true)
    } catch {
      // AntD Form highlights inline validation errors
    }
  }

  const handleApplyOverrides = async () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先勾选需要单独调整的行')
      return
    }
    const trimmedPwd = overridePassword.trim()
    if (trimmedPwd && trimmedPwd.length < 6) {
      message.warning('覆盖密码长度至少 6 位')
      return
    }
    if (!overrideRole && !trimmedPwd) {
      message.warning('请至少选择覆盖角色或输入覆盖密码')
      return
    }
    const nextOverrides: Record<number, RowOverride> = { ...overrides }
    selectedRowKeys.forEach((key) => {
      const rowNumber = Number(key)
      nextOverrides[rowNumber] = {
        ...nextOverrides[rowNumber],
        ...(overrideRole ? { role: overrideRole } : {}),
        ...(trimmedPwd ? { password: trimmedPwd } : {}),
      }
    })
    setOverrides(nextOverrides)
    setOverrideRole(undefined)
    setOverridePassword('')
    await runPreview(config, nextOverrides, false)
    message.success(`已覆盖 ${selectedRowKeys.length} 行配置并刷新校验`)
  }

  const handleClearOverrides = async () => {
    setOverrides({})
    setSelectedRowKeys([])
    await runPreview(config, {}, false)
    message.success('已清除所有行级覆盖')
  }

  const handleExecuteImport = async () => {
    if (!preview || preview.valid_count === 0) {
      message.warning('当前没有可导入的有效记录')
      return
    }
    setImporting(true)
    try {
      const result = await executeUsersImport(buildPayload(config, overrides))
      setExecuteResult(result)
      setStep(3)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      onImported?.()
      onSuccess?.()
    } catch (error) {
      message.error(responseErrorText(error) || '执行导入失败')
    } finally {
      setImporting(false)
    }
  }

  const handleExportReportCsv = () => {
    if (!preview || !executeResult) return
    const statusLabel: Record<UserImportPreviewRow['status'], string> = {
      ok: '新增',
      update: '更新邮箱',
      renamed: '重名改名新增',
      invalid: '已跳过',
    }
    const lines: string[] = [
      ['序号', '原始账号', '最终账号', '邮箱', '角色', '校验结果', '说明'].map(csvCell).join(','),
      ...preview.rows.map((row) =>
        [
          row.row_number,
          row.source_username,
          row.username,
          row.email || '',
          ROLE_LABEL_MAP[row.role] || row.role,
          statusLabel[row.status],
          row.messages.join('；'),
        ]
          .map(csvCell)
          .join(','),
      ),
    ]
    if (executeResult.errors.length > 0) {
      lines.push('')
      lines.push(csvCell('执行失败明细'))
      executeResult.errors.forEach((err) => lines.push(csvCell(err)))
    }
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
      type: 'text/csv;charset=utf-8;',
    })
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')
    triggerDownload(blob, `user_import_report_${stamp}.csv`)
    message.success('已导出导入结果 CSV')
  }

  const toggleRowPassword = (rowNumber: number) => {
    setRevealedRows((prev) => {
      const next = new Set(prev)
      if (next.has(rowNumber)) next.delete(rowNumber)
      else next.add(rowNumber)
      return next
    })
  }

  const previewCounts = useMemo(() => {
    if (!preview) return { total: 0, ok: 0, update: 0, renamed: 0, invalid: 0 }
    const ok = preview.rows.filter((r) => r.status === 'ok').length
    return {
      total: preview.total,
      ok,
      update: preview.updated_count,
      renamed: preview.renamed_count,
      invalid: preview.invalid_count,
    }
  }, [preview])

  const filteredPreviewRows = useMemo(() => {
    if (!preview) return []
    const keyword = previewSearch.trim().toLowerCase()
    return preview.rows.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false
      if (!keyword) return true
      return (
        row.username.toLowerCase().includes(keyword) ||
        row.source_username.toLowerCase().includes(keyword) ||
        row.email.toLowerCase().includes(keyword)
      )
    })
  }, [preview, statusFilter, previewSearch])

  const previewColumns: ColumnsType<UserImportPreviewRow> = useMemo(
    () => [
      {
        title: '#',
        dataIndex: 'row_number',
        width: 56,
        render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
      },
      {
        title: '最终账号',
        dataIndex: 'username',
        width: 210,
        render: (value: string, record) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <Space size={6} wrap>
              <Text code>{value || '—'}</Text>
              {record.renamed && (
                <Tag color="warning" bordered={false} style={{ marginInlineEnd: 0 }}>
                  已改名
                </Tag>
              )}
            </Space>
            {record.source_username && record.source_username !== value && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                原值：{record.source_username}
              </Text>
            )}
          </div>
        ),
      },
      {
        title: '邮箱',
        dataIndex: 'email',
        width: 190,
        ellipsis: true,
        render: (value: string) => value || <Text type="secondary">—</Text>,
      },
      {
        title: '角色',
        dataIndex: 'role',
        width: 100,
        render: (value: string) => (
          <Tag color={value === 'admin' ? 'blue' : 'default'} bordered={false}>
            {ROLE_LABEL_MAP[value] || value}
          </Tag>
        ),
      },
      {
        title: '初始密码',
        dataIndex: 'password',
        width: 150,
        render: (value: string, record) => {
          const isVisible = revealAllPasswords || revealedRows.has(record.row_number)
          return (
            <Space size={4}>
              <Text
                code={isVisible}
                type={isVisible ? undefined : 'secondary'}
                style={{ fontVariantNumeric: 'tabular-nums', letterSpacing: isVisible ? 0 : '0.1em' }}
              >
                {isVisible ? value : '••••••••'}
              </Text>
              <Button
                type="text"
                size="small"
                icon={isVisible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                onClick={() => toggleRowPassword(record.row_number)}
                aria-label={
                  isVisible
                    ? `隐藏第 ${record.row_number} 行密码`
                    : `显示第 ${record.row_number} 行密码`
                }
              />
            </Space>
          )
        },
      },
      {
        title: '校验结果',
        dataIndex: 'status',
        width: 180,
        render: (value: UserImportPreviewRow['status'], record) => {
          const detail = record.messages.join('；')
          if (value === 'invalid') {
            return (
              <Tooltip title={detail}>
                <Tag color="error" bordered={false} style={{ maxWidth: 165, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  跳过：{detail || '数据无效'}
                </Tag>
              </Tooltip>
            )
          }
          if (value === 'renamed') {
            return (
              <Tooltip title={detail}>
                <Tag color="warning" bordered={false} style={{ maxWidth: 165, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  重名改名
                </Tag>
              </Tooltip>
            )
          }
          if (value === 'update') {
            return (
              <Tooltip title={detail}>
                <Tag color="processing" bordered={false} style={{ maxWidth: 165, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  更新邮箱
                </Tag>
              </Tooltip>
            )
          }
          return (
            <Tooltip title={detail || '将作为新成员创建'}>
              <Tag color="success" bordered={false}>
                可新增
              </Tag>
            </Tooltip>
          )
        },
      },
    ],
    [revealAllPasswords, revealedRows],
  )

  const passwordStrength = evaluatePasswordStrength(config.defaultPassword)
  const samplePreview = previewNormalizeSample('Zhang San!', {
    lowercase: config.lowercase,
    removeSpaces: config.removeSpaces,
    removeSpecial: config.removeSpecial,
  })
  const overrideCount = Object.keys(overrides).length
  const allColumns = parseResult?.columns ?? []

  const renderFooter = () => {
    if (step === 0) {
      return (
        <Space>
          <Button onClick={requestClose} disabled={busy}>
            取消
          </Button>
          {parseResult && (
            <Button type="primary" onClick={() => setStep(1)}>
              下一步：列映射
            </Button>
          )}
        </Space>
      )
    }
    if (step === 1) {
      return (
        <Space>
          <Button onClick={requestClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => setStep(0)} disabled={busy}>
            上一步
          </Button>
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            onClick={handleStep2Next}
            loading={previewing}
          >
            生成校验预览
          </Button>
        </Space>
      )
    }
    if (step === 2) {
      return (
        <Space>
          <Button onClick={requestClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => setStep(1)} disabled={busy}>
            上一步
          </Button>
          <Button
            type="primary"
            icon={<UploadOutlined />}
            onClick={handleExecuteImport}
            loading={importing}
            disabled={!preview || preview.valid_count === 0}
          >
            确认导入（{preview?.valid_count ?? 0} 条）
          </Button>
        </Space>
      )
    }
    return (
      <Space>
        <Button icon={<DownloadOutlined />} onClick={handleExportReportCsv}>
          导出结果 CSV
        </Button>
        <Button onClick={resetAll}>继续导入其他文件</Button>
        <Button type="primary" icon={<CheckCircleOutlined />} onClick={onClose}>
          完成
        </Button>
      </Space>
    )
  }

  return (
    <Modal
      title="批量导入成员"
      open={open}
      width={920}
      className="stripe-modal"
      destroyOnHidden
      maskClosable={false}
      closable={!busy}
      keyboard={!busy}
      afterClose={resetAll}
      onCancel={requestClose}
      footer={renderFooter()}
    >
      <div className="ws-stack">
        <Steps
          size="small"
          current={step}
          onChange={(nextStep) => {
            if (busy || executeResult) return
            if (nextStep < step) {
              setStep(nextStep)
            }
          }}
          items={[
            { title: '上传文件' },
            { title: '列映射与策略' },
            { title: '校验预览' },
            { title: '导入报告' },
          ]}
        />

        {/* Step 1: 上传文件 */}
        {step === 0 && (
          <div className="ws-stack ws-stack--sm">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <Text style={{ color: 'var(--text-primary)' }}>
                  支持 <code>.xlsx</code> / <code>.xlsm</code>（读取首个工作表），至少包含「账号」列，「邮箱」列可选。
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  重名规则：原账号缺邮箱时自动补齐；双华为邮箱按前缀新建；其他冲突自动追加数字后缀。
                </Text>
              </div>
              <Button icon={<DownloadOutlined />} onClick={handleDownloadTemplate}>
                下载导入模板 (.xlsx)
              </Button>
            </div>

            <Dragger
              accept=".xlsx,.xlsm"
              multiple={false}
              showUploadList={false}
              disabled={parsing}
              beforeUpload={(file) => {
                void handleParse(file as File)
                return Upload.LIST_IGNORE
              }}
            >
              <p className="ant-upload-drag-icon">
                <InboxOutlined />
              </p>
              <p className="ant-upload-text">
                {parsing ? '正在解析工作表...' : '点击或拖拽 Excel 文件到此区域上传'}
              </p>
              <p className="ant-upload-hint">解析完成后将自动进入列映射配置</p>
            </Dragger>

            {parseResult && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  padding: '10px 14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--info-surface)',
                  border: '1px solid var(--info-border)',
                }}
              >
                <Space wrap>
                  <FileExcelOutlined style={{ color: 'var(--brand-600)' }} />
                  <Text strong style={{ color: 'var(--text-primary)' }}>
                    {fileName}
                  </Text>
                  <Tag bordered={false} color="blue">
                    工作表：{parseResult.sheet_name}
                  </Tag>
                  <Tag bordered={false} style={{ fontVariantNumeric: 'tabular-nums' }}>
                    共 {parseResult.total} 行 · {parseResult.columns.length} 列
                  </Tag>
                </Space>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  重新上传文件将替换当前数据
                </Text>
              </div>
            )}
          </div>
        )}

        {/* Step 2: 列映射与策略 */}
        {step === 1 && parseResult && (
          <div className="ws-stack ws-stack--sm">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <Space size={8} wrap>
                <FileExcelOutlined style={{ color: 'var(--brand-600)' }} />
                <Text style={{ color: 'var(--text-primary)' }}>{fileName}</Text>
                <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                  {parseResult.total} 条待映射记录
                </Text>
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                批量导入仅支持赋予社区成员或管理员角色
              </Text>
            </div>

            <Form<ConfigValues>
              form={configForm}
              clearOnDestroy
              layout="vertical"
              initialValues={config}
              onValuesChange={(_, allValues) => {
                setConfig((prev) => ({ ...prev, ...allValues }))
                setPreview(null)
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: '0 16px',
                }}
              >
                <Form.Item
                  name="usernameColumn"
                  label="账号所在列"
                  rules={[{ required: true, message: '请选择账号所在列' }]}
                >
                  <Select
                    placeholder="请选择作为账号的列"
                    options={allColumns.map((col) => ({ value: col, label: col }))}
                  />
                </Form.Item>

                <Form.Item name="emailColumn" label="邮箱所在列（可选）">
                  <Select
                    allowClear
                    placeholder="不映射则邮箱留空"
                    options={allColumns.map((col) => ({ value: col, label: col }))}
                  />
                </Form.Item>

                <Form.Item
                  name="defaultRole"
                  label="默认角色"
                  rules={[{ required: true, message: '请选择默认角色' }]}
                >
                  <Select options={BULK_ROLE_OPTIONS} />
                </Form.Item>

                <Form.Item
                  label="默认初始密码"
                  required
                  extra={
                    passwordStrength ? (
                      <Tag
                        color={passwordStrength.color}
                        bordered={false}
                        style={{ marginTop: 6 }}
                      >
                        {passwordStrength.label}
                      </Tag>
                    ) : (
                      '至少 6 位，建议使用右侧生成 12 位随机强密码'
                    )
                  }
                >
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item
                      name="defaultPassword"
                      noStyle
                      rules={[
                        { required: true, message: '请设置默认初始密码' },
                        { min: 6, message: '默认密码至少 6 位' },
                      ]}
                    >
                      <Input.Password
                        autoComplete="new-password"
                        placeholder="请输入或生成默认密码"
                      />
                    </Form.Item>
                    <Tooltip title="生成 12 位随机强密码">
                      <Button icon={<KeyOutlined />} onClick={handleGeneratePassword}>
                        生成
                      </Button>
                    </Tooltip>
                    <Tooltip title="复制当前默认密码">
                      <Button
                        icon={<CopyOutlined />}
                        disabled={!config.defaultPassword}
                        onClick={() =>
                          void handleCopyText(config.defaultPassword, '已复制默认密码')
                        }
                        aria-label="复制默认密码"
                      />
                    </Tooltip>
                  </Space.Compact>
                </Form.Item>
              </div>

              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    marginBottom: 8,
                  }}
                >
                  <Text strong style={{ color: 'var(--text-primary)' }}>
                    账号规范化规则
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    示例：<code>Zhang San!</code> → <code>{samplePreview || '（空）'}</code>
                  </Text>
                </div>
                <Space wrap size="middle">
                  <Form.Item name="lowercase" valuePropName="checked" noStyle>
                    <Checkbox>转为小写</Checkbox>
                  </Form.Item>
                  <Form.Item name="removeSpaces" valuePropName="checked" noStyle>
                    <Checkbox>去除空格</Checkbox>
                  </Form.Item>
                  <Form.Item name="removeSpecial" valuePropName="checked" noStyle>
                    <Checkbox>去除特殊字符（仅保留字母、数字、_、-）</Checkbox>
                  </Form.Item>
                </Space>
              </div>
            </Form>
          </div>
        )}

        {/* Step 3: 校验预览与行级调整 */}
        {step === 2 && preview && (
          <div className="ws-stack ws-stack--sm">
            <div className="ws-kpi-band ws-kpi-band--cols-5" aria-label="导入校验统计">
              <div className="ws-kpi-item">
                <span className="ws-kpi-label">总计</span>
                <span className="ws-kpi-value">{previewCounts.total}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--success">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  可新增
                </span>
                <span className="ws-kpi-value">{previewCounts.ok}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--brand">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  更新邮箱
                </span>
                <span className="ws-kpi-value">{previewCounts.update}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--warning">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  重名改名
                </span>
                <span className="ws-kpi-value">{previewCounts.renamed}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--danger">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  跳过
                </span>
                <span className="ws-kpi-value">{previewCounts.invalid}</span>
              </div>
            </div>

            <div className="ws-command-bar ws-command-bar--subtle">
              <div className="ws-command-bar__start">
                <Segmented<StatusFilter>
                  size="small"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { label: `全部 ${previewCounts.total}`, value: 'all' },
                    { label: `可新增 ${previewCounts.ok}`, value: 'ok' },
                    { label: `更新邮箱 ${previewCounts.update}`, value: 'update' },
                    { label: `重名 ${previewCounts.renamed}`, value: 'renamed' },
                    { label: `跳过 ${previewCounts.invalid}`, value: 'invalid' },
                  ]}
                />
              </div>
              <div className="ws-command-bar__end">
                <Input.Search
                  allowClear
                  size="small"
                  placeholder="搜索账号或邮箱"
                  value={previewSearch}
                  onChange={(e) => setPreviewSearch(e.target.value)}
                  style={{ width: 200 }}
                />
                <Button
                  size="small"
                  icon={revealAllPasswords ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  onClick={() => setRevealAllPasswords((prev) => !prev)}
                >
                  {revealAllPasswords ? '隐藏密码' : '显示密码'}
                </Button>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <Space wrap size={8}>
                <Text style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)' }}>
                  已选 {selectedRowKeys.length} 行
                </Text>
                <Select<'user' | 'admin'>
                  size="small"
                  allowClear
                  style={{ width: 132 }}
                  placeholder="覆盖角色"
                  value={overrideRole}
                  onChange={setOverrideRole}
                  options={BULK_ROLE_OPTIONS}
                />
                <Input.Password
                  size="small"
                  autoComplete="new-password"
                  style={{ width: 170 }}
                  placeholder="覆盖密码（至少 6 位）"
                  value={overridePassword}
                  onChange={(e) => setOverridePassword(e.target.value)}
                />
                <Button
                  size="small"
                  type="primary"
                  ghost
                  loading={previewing}
                  disabled={
                    selectedRowKeys.length === 0 ||
                    (!overrideRole && !overridePassword.trim())
                  }
                  onClick={() => void handleApplyOverrides()}
                >
                  应用到选中行
                </Button>
              </Space>
              {overrideCount > 0 && (
                <Button
                  size="small"
                  type="link"
                  onClick={() => void handleClearOverrides()}
                  disabled={previewing}
                >
                  清除行级覆盖（{overrideCount}）
                </Button>
              )}
            </div>

            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="导入校验预览表">
              <Table<UserImportPreviewRow>
                size="small"
                rowKey="row_number"
                loading={previewing}
                columns={previewColumns}
                dataSource={filteredPreviewRows}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="当前筛选条件下无匹配记录"
                    />
                  ),
                }}
                pagination={{
                  pageSize: 8,
                  showSizeChanger: false,
                  showTotal: (total) => `共 ${total} 条`,
                }}
                rowSelection={{
                  selectedRowKeys,
                  onChange: setSelectedRowKeys,
                }}
                scroll={filteredPreviewRows.length > 0 ? { x: 820 } : undefined}
              />
            </div>
          </div>
        )}

        {/* Step 4: 导入结果报告 */}
        {step === 3 && executeResult && (
          <div className="ws-stack ws-stack--sm">
            <Result
              status={executeResult.failed > 0 ? 'warning' : 'success'}
              title={
                executeResult.failed > 0
                  ? '批量导入已完成（部分记录失败）'
                  : '批量导入已完成'
              }
              subTitle={`共处理 ${executeResult.created + executeResult.updated + executeResult.skipped + executeResult.failed} 条记录，成员列表已自动同步。`}
              style={{ padding: '12px 0 4px' }}
            />

            <div className="ws-kpi-band ws-kpi-band--cols-4" aria-label="导入结果汇总">
              <div className="ws-kpi-item ws-kpi-item--success">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  新增成员
                </span>
                <span className="ws-kpi-value">{executeResult.created}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--brand">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  更新邮箱
                </span>
                <span className="ws-kpi-value">{executeResult.updated}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--warning">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  已跳过
                </span>
                <span className="ws-kpi-value">{executeResult.skipped}</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--danger">
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  导入失败
                </span>
                <span className="ws-kpi-value">{executeResult.failed}</span>
              </div>
            </div>

            {executeResult.errors.length > 0 && (
              <div className="ws-section-card ws-section-card--subtle ws-section-card--compact">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">
                      失败明细（{executeResult.errors.length} 条）
                    </div>
                  </div>
                  <div className="ws-section-actions">
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() =>
                        void handleCopyText(
                          executeResult.errors.join('\n'),
                          '已复制全部失败明细',
                        )
                      }
                    >
                      复制错误明细
                    </Button>
                  </div>
                </div>
                <div
                  className="ws-section-body"
                  style={{ maxHeight: 180, overflowY: 'auto' }}
                >
                  <ul
                    style={{
                      margin: 0,
                      paddingInlineStart: 18,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      color: 'var(--status-danger)',
                      fontSize: 13,
                    }}
                  >
                    {executeResult.errors.map((err, index) => (
                      <li key={`${index}-${err}`}>{err}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {executeResult.failed === 0 && (
              <Alert
                type="info"
                showIcon
                message="安全提示：请通过安全渠道向新导入成员同步初始密码，并建议其首次登录后立即修改密码。"
              />
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

export default ImportUsersModal
