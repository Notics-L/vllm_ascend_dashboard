import React, { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Empty } from 'antd'
import { VerticalAlignBottomOutlined } from '@ant-design/icons'
import type { DiagnosisMessage } from '../services/issueDiagnosis'
import { CodeBlockPre } from './MarkdownRenderer'
import './MarkdownRenderer.css'

const NEAR_BOTTOM_PX = 80

interface DiagnosisSummary {
  total_content_length: number
  duration_seconds: number
  chunk_count: number
  finish_reason?: string | null
  continuation_count?: number
}

interface StreamMarkdownRendererProps {
  content: string
  messages?: DiagnosisMessage[]
  isStreaming: boolean
  meta?: { provider: string; model: string } | null
  summary?: DiagnosisSummary | null
  runId?: number
}

export type { DiagnosisSummary }

const StreamMarkdownRenderer: React.FC<StreamMarkdownRendererProps> = ({
  content,
  messages,
  isStreaming,
  meta,
  summary,
  runId,
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)
  const isProgrammaticScrollRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const prevIsStreamingRef = useRef(isStreaming)
  const [isAutoScrollPaused, setIsAutoScrollPaused] = useState(false)

  const displayMessages: DiagnosisMessage[] = messages?.length
    ? messages
    : content
      ? [{ role: 'assistant', content }]
      : []
  const contentSignature = displayMessages.map(item => item.content).join('\u0000')

  const scrollToBottom = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    isProgrammaticScrollRef.current = true
    el.scrollTop = el.scrollHeight
    lastScrollTopRef.current = el.scrollTop
    autoScrollRef.current = true
    setIsAutoScrollPaused(false)
  }, [])

  // Reset auto-scroll when starting a fresh diagnosis run or when cleared.
  useEffect(() => {
    autoScrollRef.current = true
    setIsAutoScrollPaused(false)
    if (containerRef.current) {
      isProgrammaticScrollRef.current = true
      containerRef.current.scrollTop = containerRef.current.scrollHeight
      lastScrollTopRef.current = containerRef.current.scrollTop
    }
  }, [runId])

  useEffect(() => {
    const startedStreaming = isStreaming && !prevIsStreamingRef.current
    prevIsStreamingRef.current = isStreaming
    if (startedStreaming || displayMessages.length === 0) {
      autoScrollRef.current = true
      setIsAutoScrollPaused(false)
      if (containerRef.current) {
        isProgrammaticScrollRef.current = true
        containerRef.current.scrollTop = containerRef.current.scrollHeight
        lastScrollTopRef.current = containerRef.current.scrollTop
      }
    }
  }, [isStreaming, displayMessages.length])

  useEffect(() => {
    if (autoScrollRef.current && containerRef.current) {
      const el = containerRef.current
      isProgrammaticScrollRef.current = true
      el.scrollTop = el.scrollHeight
      lastScrollTopRef.current = el.scrollTop
    }
  }, [contentSignature])

  const handleScroll = () => {
    const el = containerRef.current
    if (!el) return
    const { scrollTop, scrollHeight, clientHeight } = el
    if (isProgrammaticScrollRef.current) {
      isProgrammaticScrollRef.current = false
      lastScrollTopRef.current = scrollTop
      return
    }
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight
    const isNearBottom = distanceFromBottom <= NEAR_BOTTOM_PX
    const scrolledUp = scrollTop < lastScrollTopRef.current
    lastScrollTopRef.current = scrollTop

    if (isNearBottom) {
      autoScrollRef.current = true
      setIsAutoScrollPaused(false)
    } else if (scrolledUp || distanceFromBottom > NEAR_BOTTOM_PX) {
      autoScrollRef.current = false
      setIsAutoScrollPaused(true)
    }
  }

  return (
    <div className="stream-md-root">
      {(meta || summary || isStreaming) && (
        <div className="stream-md-bar" style={{ fontSize: 12 }}>
          {meta && (
            <span>
              模型: {meta.provider}/{meta.model}
            </span>
          )}
          {summary && (
            <span>
              耗时: {summary.duration_seconds}s · 输出: {summary.total_content_length} 字符
            </span>
          )}
          {isStreaming && !summary && (
            <span style={{ color: 'var(--brand-600)' }}>生成中...</span>
          )}
        </div>
      )}

      <div className="stream-md-viewport-wrap">
        <div
          ref={containerRef}
          onScroll={handleScroll}
          className="stream-md-viewport"
        >
          {displayMessages.length ? (
            <div className="stream-md-thread">
              {displayMessages.map((item, index) => {
                const isUser = item.role === 'user'
                const isActiveAssistant = isStreaming
                  && item.role === 'assistant'
                  && index === displayMessages.length - 1
                return (
                  <div
                    key={`${item.role}-${index}`}
                    className={isUser ? 'stream-md-msg is-user' : 'stream-md-msg'}
                  >
                    <div className="stream-md-role" style={{ fontWeight: 600 }}>
                      {isUser ? '追问' : 'AI 分析'}
                    </div>
                    {item.content ? (
                      <div className="md-prose">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            table: ({ node: _node, ...props }) => (
                              <div className="md-table-wrap">
                                <table className="md-table" {...props} />
                              </div>
                            ),
                            th: ({ node: _node, ...props }) => <th {...props} />,
                            td: ({ node: _node, ...props }) => <td {...props} />,
                            blockquote: ({ node: _node, ...props }) => (
                              <blockquote className="md-blockquote" {...props} />
                            ),
                            code: ({ node: _node, ...props }) => (
                              <code className="md-inline-code" style={{ fontSize: 12, fontFamily: 'var(--font-mono)' }} {...props} />
                            ),
                            pre: ({ node: _node, ...props }) => <CodeBlockPre {...props} />,
                            a: ({ node: _node, ...props }) => (
                              <a className="md-link" target="_blank" rel="noopener noreferrer" {...props} />
                            ),
                          }}
                        >
                          {item.content}
                        </ReactMarkdown>
                      </div>
                    ) : (
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {isActiveAssistant ? '正在生成分析结果...' : '本轮未生成回答'}
                      </span>
                    )}
                    {isActiveAssistant && (
                      <span style={{ color: 'var(--brand-600)', fontWeight: 'bold' }}>▊</span>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="stream-md-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={isStreaming ? '正在生成分析结果...' : '点击"开始诊断"按钮进行问题定位'}
              />
            </div>
          )}
        </div>

        {isStreaming && isAutoScrollPaused && (
          <button
            type="button"
            className="stream-md-scroll-btn"
            onClick={scrollToBottom}
            aria-label="回到底部"
            style={{
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            <VerticalAlignBottomOutlined />
            <span>回到底部</span>
          </button>
        )}
      </div>
    </div>
  )
}

export default StreamMarkdownRenderer
