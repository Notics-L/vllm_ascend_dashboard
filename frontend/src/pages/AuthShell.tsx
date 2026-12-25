import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react'
import BrandMark from '../components/BrandMark'
import './Login.css'

const GlassCard = lazy(() =>
  import('../components/liquid-glass/glass-card').catch(() => ({ default: () => <></> })),
)

function GlassBackdrop() {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const target = canvas.current!
    let active = true
    let dispose: (() => void) | undefined
    // Keep authentication independent of Three.js loading or WebGL availability.
    import('./signalField')
      .then(({ createSignalField }) => {
        if (active) dispose = createSignalField(target)
      })
      .catch(() => {
        if (active) target.hidden = true
      })
    return () => {
      active = false
      dispose?.()
    }
  }, [])

  return <canvas className="glass-backdrop" ref={canvas} aria-hidden="true" />
}

export default function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="login-page">
      <GlassBackdrop />
      <section className="login-card" aria-label={title}>
        {/* Keep the form mounted independently of the decorative lens. */}
        <Suspense fallback={null}>
          <GlassCard className="auth-lens" material="tinted" surface="liquid" aria-hidden="true" />
        </Suspense>
        <BrandMark title="vLLM Ascend" />
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  )
}
