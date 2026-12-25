import '@ant-design/v5-patch-for-react-19'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/noto-sans-sc/wght.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import ErrorBoundary from './components/ErrorBoundary.tsx'

// Recover cleanly when a deploy invalidates old hashed lazy-loaded route chunks.
// Uses a 15s timestamp cooldown so a persistently failing chunk never triggers an infinite reload loop.
const CHUNK_RELOAD_TS_KEY = 'vite_preload_error_last_reload'
const CHUNK_RELOAD_COOLDOWN_MS = 15_000
window.addEventListener('vite:preloadError', (event) => {
  const now = Date.now()
  try {
    const lastReload = Number(sessionStorage.getItem(CHUNK_RELOAD_TS_KEY) || '0')
    if (
      Number.isFinite(lastReload) &&
      lastReload > 0 &&
      now >= lastReload &&
      now - lastReload < CHUNK_RELOAD_COOLDOWN_MS
    ) {
      return
    }
    sessionStorage.setItem(CHUNK_RELOAD_TS_KEY, String(now))
  } catch {
    // Storage unavailable (e.g. private mode); let ErrorBoundary handle instead of risking a reload loop
    return
  }
  event.preventDefault()
  window.location.reload()
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
