import { useState } from 'react'

export function useDailyRefreshFeedback(refresh: () => unknown) {
  const [pending, setPending] = useState(false)

  const run = async () => {
    setPending(true)
    try {
      await refresh()
    } finally {
      setPending(false)
    }
  }

  return { pending, run }
}
