import { errorText } from '../utils/requestError'
import { useState, useCallback, useEffect, useRef } from 'react'
import { message } from 'antd'
import {
  IssueDiagnosisRequest,
  type DiagnosisMessage,
  CIJobOption,
  getFailedCIJobs,
  streamDiagnosis,
  saveDiagnosisRecord,
  toggleDiagnosisLike,
} from '../services/issueDiagnosis'
import { buildFollowUpRequest, canAskFollowUp } from '../services/issueDiagnosisConversation'
import type { DiagnosisSummary } from '../components/StreamMarkdownRenderer'

const SESSION_STORAGE_KEY = 'issue_diagnosis_session_v1'
const MAX_LOG_FILE_BYTES = 200 * 1024
const MAX_LOG_CHARS = 50_000

export interface FailedFollowUpState {
  question: string
  error: string
}

interface PersistedDiagnosisSession {
  dataSourceType: string
  prNumber: number | null
  selectedJobId: number | null
  userPrompt: string
  logContent: string
  streamContent: string
  conversation: DiagnosisMessage[]
  baseRequest: IssueDiagnosisRequest | null
  meta: { provider: string; model: string } | null
  summary: DiagnosisSummary | null
  historyId: number | null
  isLiked: boolean
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to textarea copy when Clipboard API is unavailable or blocked.
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}

function appendAssistantChunk(messages: DiagnosisMessage[], chunk: string): DiagnosisMessage[] {
  const next = [...messages]
  const last = next[next.length - 1]
  if (!last || last.role !== 'assistant') return next
  next[next.length - 1] = { ...last, content: last.content + chunk }
  return next
}

function removeEmptyAssistantTail(messages: DiagnosisMessage[]): DiagnosisMessage[] {
  const last = messages[messages.length - 1]
  return last?.role === 'assistant' && !last.content.trim()
    ? messages.slice(0, -1)
    : messages
}

function rollbackUnansweredFollowUp(messages: DiagnosisMessage[], question: string): DiagnosisMessage[] {
  const trimmed = removeEmptyAssistantTail(messages)
  const last = trimmed[trimmed.length - 1]
  if (last?.role === 'user' && last.content === question) {
    return trimmed.slice(0, -1)
  }
  return trimmed
}

function sanitizePersistedConversation(raw: unknown): DiagnosisMessage[] {
  if (!Array.isArray(raw)) return []
  const valid: DiagnosisMessage[] = []
  for (const item of raw) {
    if (
      typeof item === 'object'
      && item !== null
      && (item.role === 'user' || item.role === 'assistant')
      && typeof item.content === 'string'
      && item.content.trim()
    ) {
      valid.push({ role: item.role, content: item.content })
    }
  }
  // Never restore an orphan unanswered user turn at the tail.
  while (valid.length > 0 && valid[valid.length - 1].role === 'user') {
    valid.pop()
  }
  return valid
}

function loadPersistedSession(): Partial<PersistedDiagnosisSession> | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PersistedDiagnosisSession>
    if (!parsed || typeof parsed !== 'object') return null
    const conversation = sanitizePersistedConversation(parsed.conversation)
    const firstAssistant = conversation.find(item => item.role === 'assistant')?.content ?? ''
    const streamContent = typeof parsed.streamContent === 'string' && parsed.streamContent.trim()
      ? parsed.streamContent
      : firstAssistant
    return {
      dataSourceType: typeof parsed.dataSourceType === 'string' ? parsed.dataSourceType : 'pr_pipeline',
      prNumber: typeof parsed.prNumber === 'number' ? parsed.prNumber : null,
      selectedJobId: typeof parsed.selectedJobId === 'number' ? parsed.selectedJobId : null,
      userPrompt: typeof parsed.userPrompt === 'string' ? parsed.userPrompt : '',
      logContent: typeof parsed.logContent === 'string' ? parsed.logContent.slice(0, MAX_LOG_CHARS) : '',
      streamContent,
      conversation,
      baseRequest: parsed.baseRequest && typeof parsed.baseRequest === 'object' ? parsed.baseRequest : null,
      meta: parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : null,
      summary: parsed.summary && typeof parsed.summary === 'object' ? parsed.summary : null,
      historyId: typeof parsed.historyId === 'number' ? parsed.historyId : null,
      isLiked: Boolean(parsed.isLiked),
    }
  } catch {
    return null
  }
}

function savePersistedSession(session: PersistedDiagnosisSession) {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
  } catch {
    // Quota exceeded: retry without large raw logContent so conversation turns still survive reload.
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ ...session, logContent: '' }))
    } catch {
      // Ignore storage failures (private browsing / disabled storage).
    }
  }
}

function clearPersistedSession() {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY)
  } catch {
    // Ignore storage failures.
  }
}

function formatConversation(messages: DiagnosisMessage[]): string {
  return messages
    .map(item => `## ${item.role === 'assistant' ? 'AI 分析' : '追问'}\n\n${item.content}`)
    .join('\n\n')
}

export function useIssueDiagnosis() {
  const initialSessionRef = useRef<Partial<PersistedDiagnosisSession> | null | undefined>(undefined)
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = loadPersistedSession()
  }
  const initialSession = initialSessionRef.current

  const activeController = useRef<AbortController | null>(null)
  const pendingFollowUpRef = useRef<{ question: string; receivedChunk: boolean } | null>(null)

  const [dataSourceType, setDataSourceType] = useState<string>(initialSession?.dataSourceType ?? 'pr_pipeline')
  const [prNumber, setPrNumber] = useState<number | null>(initialSession?.prNumber ?? null)
  const [selectedJobId, setSelectedJobId] = useState<number | null>(initialSession?.selectedJobId ?? null)
  const [userPrompt, setUserPrompt] = useState(initialSession?.userPrompt ?? '')
  const [logContent, setLogContent] = useState(initialSession?.logContent ?? '')
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamRunId, setStreamRunId] = useState(0)
  const [streamContent, setStreamContent] = useState(initialSession?.streamContent ?? '')
  const [conversation, setConversation] = useState<DiagnosisMessage[]>(initialSession?.conversation ?? [])
  const [baseRequest, setBaseRequest] = useState<IssueDiagnosisRequest | null>(initialSession?.baseRequest ?? null)
  const [followUpQuestion, setFollowUpQuestion] = useState('')
  const [failedFollowUp, setFailedFollowUp] = useState<FailedFollowUpState | null>(null)
  const [meta, setMeta] = useState<{ provider: string; model: string } | null>(initialSession?.meta ?? null)
  const [summary, setSummary] = useState<DiagnosisSummary | null>(initialSession?.summary ?? null)
  const [error, setError] = useState<string | null>(null)
  const [historyId, setHistoryId] = useState<number | null>(initialSession?.historyId ?? null)
  const [isLiked, setIsLiked] = useState(initialSession?.isLiked ?? false)

  const [ciJobOptions, setCiJobOptions] = useState<CIJobOption[]>([])
  const [loadingJobs, setLoadingJobs] = useState(false)

  const loadCIJobs = useCallback(async () => {
    setLoadingJobs(true)
    try {
      const jobs = await getFailedCIJobs(7)
      setCiJobOptions(jobs)
    } catch {
      message.error('获取CI Job列表失败')
    } finally {
      setLoadingJobs(false)
    }
  }, [])

  useEffect(() => {
    if (dataSourceType === 'ci_job' && ciJobOptions.length === 0) loadCIJobs()
  }, [dataSourceType, ciJobOptions.length, loadCIJobs])

  useEffect(() => () => activeController.current?.abort(), [])

  // Persist completed diagnosis and follow-up turns across reloads/navigation.
  useEffect(() => {
    if (isStreaming) return
    const hasState = Boolean(
      conversation.length > 0
      || streamContent.trim()
      || userPrompt.trim()
      || logContent.trim()
      || prNumber !== null
      || selectedJobId !== null,
    )
    if (!hasState) {
      clearPersistedSession()
      return
    }
    savePersistedSession({
      dataSourceType,
      prNumber,
      selectedJobId,
      userPrompt,
      logContent,
      streamContent,
      conversation: sanitizePersistedConversation(conversation),
      baseRequest,
      meta,
      summary,
      historyId,
      isLiked,
    })
  }, [
    isStreaming,
    dataSourceType,
    prNumber,
    selectedJobId,
    userPrompt,
    logContent,
    streamContent,
    conversation,
    baseRequest,
    meta,
    summary,
    historyId,
    isLiked,
  ])

  const clearDiagnosis = useCallback(() => {
    activeController.current?.abort()
    activeController.current = null
    pendingFollowUpRef.current = null
    setIsStreaming(false)
    setStreamContent('')
    setConversation([])
    setBaseRequest(null)
    setFollowUpQuestion('')
    setFailedFollowUp(null)
    setMeta(null)
    setSummary(null)
    setError(null)
    setHistoryId(null)
    setIsLiked(false)
    clearPersistedSession()
  }, [])

  const handleStopDiagnosis = useCallback(() => {
    if (!activeController.current && !isStreaming) return
    activeController.current?.abort()
    activeController.current = null
    setIsStreaming(false)

    const pendingFollowUp = pendingFollowUpRef.current
    pendingFollowUpRef.current = null
    if (pendingFollowUp && !pendingFollowUp.receivedChunk) {
      setConversation(previous => rollbackUnansweredFollowUp(previous, pendingFollowUp.question))
      setFollowUpQuestion(prev => (prev.trim() ? prev : pendingFollowUp.question))
    } else {
      setConversation(removeEmptyAssistantTail)
    }
    message.info('已停止生成')
  }, [isStreaming])

  const handleDataSourceTypeChange = useCallback((type: string) => {
    setDataSourceType(type)
    setSelectedJobId(null)
    setPrNumber(null)
    clearDiagnosis()
  }, [clearDiagnosis])

  const handleStartDiagnosis = useCallback(async () => {
    if (dataSourceType === 'pr_pipeline' && !prNumber) {
      message.warning('请输入 PR 编号')
      return
    }
    if (dataSourceType === 'ci_job' && !selectedJobId && !userPrompt && !logContent) {
      message.warning('请选择 CI Job 或输入提示词/日志内容')
      return
    }
    if (dataSourceType === 'manual' && !userPrompt && !logContent) {
      message.warning('请输入提示词或日志内容')
      return
    }

    const effectiveType = dataSourceType === 'ci_job' && !selectedJobId
      ? 'manual'
      : dataSourceType as IssueDiagnosisRequest['data_source_type']
    const request: IssueDiagnosisRequest = { data_source_type: effectiveType }
    if (effectiveType === 'pr_pipeline' && prNumber) request.pr_number = prNumber
    if (effectiveType === 'ci_job' && selectedJobId) request.job_id = selectedJobId

    let prompt = userPrompt
    if (logContent) {
      prompt = prompt
        ? `${prompt}\n\n### 用户提供的日志内容\n${logContent}`
        : `请分析以下日志内容，定位问题根因并给出改进建议：\n\n${logContent}`
    }
    if (prompt) request.user_prompt = prompt

    const targetId = effectiveType === 'pr_pipeline'
      ? String(prNumber)
      : effectiveType === 'ci_job' && selectedJobId
        ? String(selectedJobId)
        : `manual_${Date.now()}`
    let targetLabel: string | undefined
    if (effectiveType === 'pr_pipeline') targetLabel = `PR #${prNumber}`
    if (effectiveType === 'ci_job' && selectedJobId) {
      const job = ciJobOptions.find(item => item.job_id === selectedJobId)
      targetLabel = job ? `${job.workflow_name} - ${job.job_name}` : undefined
    }

    activeController.current?.abort()
    const controller = new AbortController()
    activeController.current = controller
    pendingFollowUpRef.current = null
    setStreamRunId(id => id + 1)
    setIsStreaming(true)
    setStreamContent('')
    setConversation([{ role: 'assistant', content: '' }])
    setBaseRequest(request)
    setFailedFollowUp(null)
    setMeta(null)
    setSummary(null)
    setError(null)
    setHistoryId(null)
    setIsLiked(false)

    let accumulated = ''
    let localMeta: { provider: string; model: string } | null = null

    try {
      await streamDiagnosis(
        request,
        chunk => {
          if (controller.signal.aborted) return
          accumulated += chunk
          setStreamContent(previous => previous + chunk)
          setConversation(previous => appendAssistantChunk(previous, chunk))
        },
        value => {
          if (controller.signal.aborted) return
          localMeta = value
          setMeta(value)
        },
        value => {
          if (controller.signal.aborted) return
          setSummary(value)
          if (accumulated.trim()) {
            saveDiagnosisRecord({
              diagnosis_type: effectiveType,
              target_id: targetId,
              target_label: targetLabel,
              report_content: accumulated,
              model_used: localMeta?.model,
              duration_seconds: value.duration_seconds,
              status: 'success',
            }).then(result => {
              if (result.id) setHistoryId(result.id)
            }).catch(saveError => console.warn('保存诊断记录失败:', saveError))
          }
        },
        errorMessage => {
          if (controller.signal.aborted) return
          setError(errorMessage)
          setConversation(removeEmptyAssistantTail)
        },
        controller.signal,
      )
    } catch (requestError) {
      if (!controller.signal.aborted) {
        setError(errorText(requestError) || '诊断请求失败')
        setConversation(removeEmptyAssistantTail)
      }
    } finally {
      if (activeController.current === controller) {
        activeController.current = null
        setIsStreaming(false)
      }
    }
  }, [dataSourceType, prNumber, selectedJobId, userPrompt, logContent, ciJobOptions])

  const submitFollowUp = useCallback(async (rawQuestion: string) => {
    const question = rawQuestion.trim()
    if (!question || !baseRequest || !conversation.length) return
    if (!canAskFollowUp(conversation)) {
      message.warning('当前会话已达到追问上限，请开始新的诊断')
      return
    }

    const request = buildFollowUpRequest(baseRequest, conversation, question)
    activeController.current?.abort()
    const controller = new AbortController()
    activeController.current = controller
    pendingFollowUpRef.current = { question, receivedChunk: false }

    setStreamRunId(id => id + 1)
    setConversation(previous => [
      ...previous,
      { role: 'user', content: question },
      { role: 'assistant', content: '' },
    ])
    setFollowUpQuestion('')
    setFailedFollowUp(null)
    setError(null)
    setSummary(null)
    setIsStreaming(true)

    const recoverFromFailure = (errMsg: string) => {
      const receivedChunk = pendingFollowUpRef.current?.receivedChunk ?? false
      pendingFollowUpRef.current = null
      setError(errMsg)
      if (!receivedChunk) {
        setConversation(previous => rollbackUnansweredFollowUp(previous, question))
      } else {
        setConversation(removeEmptyAssistantTail)
      }
      setFollowUpQuestion(prev => (prev.trim() ? prev : question))
      setFailedFollowUp({ question, error: errMsg })
    }

    try {
      await streamDiagnosis(
        request,
        chunk => {
          if (!controller.signal.aborted) {
            if (pendingFollowUpRef.current && chunk) {
              pendingFollowUpRef.current.receivedChunk = true
            }
            setConversation(previous => appendAssistantChunk(previous, chunk))
          }
        },
        value => { if (!controller.signal.aborted) setMeta(value) },
        value => {
          if (!controller.signal.aborted) {
            pendingFollowUpRef.current = null
            setSummary(value)
          }
        },
        errorMessage => {
          if (controller.signal.aborted) return
          recoverFromFailure(errorMessage || '追问请求失败')
        },
        controller.signal,
      )
    } catch (requestError) {
      if (!controller.signal.aborted) {
        recoverFromFailure(errorText(requestError) || '追问请求失败')
      }
    } finally {
      if (activeController.current === controller) {
        activeController.current = null
        pendingFollowUpRef.current = null
        setIsStreaming(false)
      }
    }
  }, [baseRequest, conversation])

  const handleFollowUp = useCallback(() => {
    void submitFollowUp(followUpQuestion)
  }, [followUpQuestion, submitFollowUp])

  const handleRetryFollowUp = useCallback(() => {
    if (!failedFollowUp) return
    void submitFollowUp(failedFollowUp.question)
  }, [failedFollowUp, submitFollowUp])

  const handleCopy = useCallback(async () => {
    const formatted = formatConversation(conversation)
    if (!formatted.trim()) {
      message.warning('暂无可复制的内容')
      return
    }
    const ok = await copyTextToClipboard(formatted)
    if (ok) {
      message.success('已复制到剪贴板')
    } else {
      message.error('复制失败，请手动选中内容复制')
    }
  }, [conversation])

  const handleExport = useCallback(() => {
    if (!conversation.length) { message.warning('暂无可导出的内容'); return }
    const blob = new Blob([formatConversation(conversation)], { type: 'text/markdown;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `issue_diagnosis_${new Date().toISOString().slice(0, 10)}.md`
    link.click()
    URL.revokeObjectURL(link.href)
    message.success('已导出')
  }, [conversation])

  const handleReset = useCallback(() => {
    clearDiagnosis()
    setUserPrompt('')
    setLogContent('')
  }, [clearDiagnosis])

  const handleLike = useCallback(async () => {
    if (!historyId) return
    try {
      const result = await toggleDiagnosisLike(historyId)
      setIsLiked(result.is_liked)
      message.success(result.is_liked ? '已点赞' : '已取消点赞')
    } catch {
      message.error('点赞失败')
    }
  }, [historyId])

  const handleLogFileUpload = useCallback((file: File) => {
    if (file.size > MAX_LOG_FILE_BYTES) {
      message.warning(
        `日志文件过大（${(file.size / 1024).toFixed(1)} KB），最大支持 ${MAX_LOG_FILE_BYTES / 1024} KB，请截取关键片段后上传`,
      )
      return false
    }
    const reader = new FileReader()
    reader.onerror = () => {
      message.error('读取日志文件失败，请检查文件编码或权限后重试')
    }
    reader.onload = event => {
      const raw = typeof event.target?.result === 'string' ? event.target.result : ''
      if (raw.length > MAX_LOG_CHARS) {
        const truncated = raw.slice(0, MAX_LOG_CHARS)
        setLogContent(truncated)
        message.warning(
          `日志内容超过 ${MAX_LOG_CHARS.toLocaleString()} 字符上限，已自动截断至前 ${MAX_LOG_CHARS.toLocaleString()} 字符`,
        )
        return
      }
      setLogContent(raw)
      message.success(`已加载日志文件 (${raw.length} 字符)`)
    }
    reader.readAsText(file)
    return false
  }, [])

  return {
    dataSourceType,
    prNumber,
    selectedJobId,
    userPrompt,
    logContent,
    isStreaming,
    streamRunId,
    streamContent,
    conversation,
    followUpAllowed: canAskFollowUp(conversation),
    followUpQuestion,
    failedFollowUp,
    meta,
    summary,
    error,
    historyId,
    isLiked,
    ciJobOptions,
    loadingJobs,
    setPrNumber,
    setSelectedJobId,
    setUserPrompt,
    setLogContent,
    setFollowUpQuestion,
    clearError: () => setError(null),
    clearFailedFollowUp: () => setFailedFollowUp(null),
    handleLike,
    handleDataSourceTypeChange,
    handleStartDiagnosis,
    handleStopDiagnosis,
    handleFollowUp,
    handleRetryFollowUp,
    handleCopy,
    handleExport,
    handleReset,
    handleLogFileUpload,
  }
}
