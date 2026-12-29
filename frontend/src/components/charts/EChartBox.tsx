import * as echarts from 'echarts'
import type { ECharts, EChartsOption } from 'echarts'
import { useEffect, useRef, type CSSProperties } from 'react'

export type { ECharts, EChartsOption }

export type EChartEventHandler = (params: unknown) => void

export interface EChartBoxProps {
  /** Complete ECharts 5.6 option object. Applied in-place via `setOption` without re-initializing. */
  option: EChartsOption
  /** Container height (numbers are treated as px; default `280`). */
  height?: number | string
  /** Optional className applied to the chart host element. */
  className?: string
  /** Optional inline styles merged onto the chart host element. */
  style?: CSSProperties
  /** Map of ECharts event names (e.g. `'click'`, `'mouseover'`) to handlers. */
  onEvents?: Record<string, EChartEventHandler>
  /** Accessible label for the chart region (sets `role="img"` and `aria-label`). */
  ariaLabel?: string
  /** Optional callback receiving the live ECharts instance on mount and `null` on unmount. */
  onChartReady?: (instance: ECharts | null) => void
}

export function EChartBox({
  option,
  height = 280,
  className,
  style,
  onEvents,
  ariaLabel,
  onChartReady,
}: EChartBoxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<ECharts | null>(null)
  const onEventsRef = useRef(onEvents)
  const onChartReadyRef = useRef(onChartReady)

  onEventsRef.current = onEvents
  onChartReadyRef.current = onChartReady

  // Initialize once per mount, observe container size with rAF-debounced ResizeObserver, dispose on unmount.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const instance = echarts.getInstanceByDom(el) ?? echarts.init(el)
    chartRef.current = instance
    onChartReadyRef.current?.(instance)

    let rafId: number | null = null
    const scheduleResize = () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (!instance.isDisposed() && el.clientWidth > 0 && el.clientHeight > 0) {
          instance.resize()
        }
      })
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleResize)
      observer.observe(el)
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', scheduleResize)
    }

    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      if (observer) {
        observer.disconnect()
      } else if (typeof window !== 'undefined') {
        window.removeEventListener('resize', scheduleResize)
      }
      onChartReadyRef.current?.(null)
      if (!instance.isDisposed()) {
        instance.dispose()
      }
      chartRef.current = null
    }
  }, [])

  // Non-disposing option updates on data/theme changes.
  useEffect(() => {
    const instance = chartRef.current
    if (!instance || instance.isDisposed()) return
    instance.setOption(option, { notMerge: true, lazyUpdate: true })
  }, [option])

  // Bind ECharts events cleanly without re-creating the chart instance.
  const eventKeys = onEvents ? Object.keys(onEvents).sort().join('\u0000') : ''
  useEffect(() => {
    const instance = chartRef.current
    if (!instance || instance.isDisposed() || !eventKeys) return

    const names = eventKeys.split('\u0000')
    const bindings = names.map((name) => {
      const handler = (params: unknown) => {
        onEventsRef.current?.[name]?.(params)
      }
      instance.on(name, handler)
      return [name, handler] as const
    })

    return () => {
      if (instance.isDisposed()) return
      for (const [name, handler] of bindings) {
        instance.off(name, handler)
      }
    }
  }, [eventKeys])

  const resolvedHeight = typeof height === 'number' ? `${height}px` : height

  return (
    <div
      ref={containerRef}
      className={className}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      style={{ width: '100%', height: resolvedHeight, minWidth: 0, ...style }}
    />
  )
}

export default EChartBox
