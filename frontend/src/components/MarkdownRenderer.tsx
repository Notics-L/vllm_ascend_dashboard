import React, { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './MarkdownRenderer.css'

async function copyCodeText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand when Clipboard API is unavailable or denied.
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

export const CodeBlockPre: React.FC<React.HTMLAttributes<HTMLPreElement>> = ({
  children,
  style,
  ...rest
}) => {
  const preRef = useRef<HTMLPreElement>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  const handleCopy = async () => {
    const text = preRef.current?.textContent ?? ''
    if (!text) return
    const ok = await copyCodeText(text)
    setCopyState(ok ? 'copied' : 'failed')
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      setCopyState('idle')
      timerRef.current = null
    }, 1800)
  }

  const label = copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制'
  const copyClass = copyState === 'copied'
    ? 'md-code-copy is-copied'
    : copyState === 'failed'
      ? 'md-code-copy is-failed'
      : 'md-code-copy'

  return (
    <div className="md-code-block">
      <button
        type="button"
        className={copyClass}
        onClick={() => { void handleCopy() }}
        aria-label={copyState === 'copied' ? '已复制代码块' : '复制代码块'}
        style={{
          fontSize: 11,
          lineHeight: '18px',
        }}
      >
        {label}
      </button>
      <pre
        ref={preRef}
        className="md-code-pre"
        style={{
          fontSize: 12,
          ...style,
        }}
        {...rest}
      >
        {children}
      </pre>
    </div>
  )
}

interface MarkdownRendererProps {
  content: string
  skipHtml?: boolean
  maxHeight?: number
  style?: React.CSSProperties
}

const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  skipHtml = false,
  maxHeight,
  style,
}) => {
  return (
    <div
      className="md-prose"
      style={{
        ...style,
        ...(maxHeight ? { maxHeight, overflowY: 'auto' } : {}),
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml={skipHtml}
        components={{
          h1: ({ node: _node, ...props }) => <h1 style={{ fontSize: 20, fontWeight: 700, margin: '16px 0 8px', color: 'var(--text-primary)' }} {...props} />,
          h2: ({ node: _node, ...props }) => <h2 style={{ fontSize: 18, fontWeight: 700, margin: '14px 0 8px', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 6, color: 'var(--text-primary)' }} {...props} />,
          h3: ({ node: _node, ...props }) => <h3 style={{ fontSize: 15, fontWeight: 600, margin: '12px 0 6px', color: 'var(--brand-600)' }} {...props} />,
          h4: ({ node: _node, ...props }) => <h4 style={{ fontSize: 14, fontWeight: 600, margin: '10px 0 4px', color: 'var(--text-primary)' }} {...props} />,
          p: ({ node: _node, ...props }) => <p style={{ margin: '6px 0', lineHeight: 1.8, fontSize: 13, color: 'var(--text-primary)' }} {...props} />,
          ul: ({ node: _node, ...props }) => <ul style={{ margin: '6px 0', paddingLeft: 20, fontSize: 13, color: 'var(--text-primary)' }} {...props} />,
          ol: ({ node: _node, ...props }) => <ol style={{ margin: '6px 0', paddingLeft: 20, fontSize: 13, color: 'var(--text-primary)' }} {...props} />,
          li: ({ node: _node, ...props }) => <li style={{ margin: '3px 0', lineHeight: 1.7 }} {...props} />,
          blockquote: ({ node: _node, ...props }) => (
            <blockquote className="md-blockquote" style={{ fontSize: 13 }} {...props} />
          ),
          table: ({ node: _node, ...props }) => (
            <div className="md-table-wrap">
              <table className="md-table" style={{ fontSize: 12 }} {...props} />
            </div>
          ),
          th: ({ node: _node, ...props }) => (
            <th style={{ fontSize: 12, fontWeight: 600 }} {...props} />
          ),
          td: ({ node: _node, ...props }) => (
            <td style={{ fontSize: 12 }} {...props} />
          ),
          code: ({ node: _node, ...props }) => (
            <code className="md-inline-code" style={{ fontSize: 12, fontFamily: 'monospace' }} {...props} />
          ),
          pre: ({ node: _node, ...props }) => <CodeBlockPre {...props} />,
          strong: ({ node: _node, ...props }) => <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }} {...props} />,
          a: ({ node: _node, ...props }) => <a className="md-link" target="_blank" rel="noopener noreferrer" {...props} />,
          hr: () => <hr style={{ margin: '16px 0', border: 'none', borderTop: '1px solid var(--border-subtle)' }} />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}

export default MarkdownRenderer
