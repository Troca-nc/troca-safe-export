import { useCallback, useRef, useState } from 'react'

export const turnstileEnabled = Boolean(
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() &&
  !process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY.toLowerCase().includes('changeme')
)

export async function submitWithTurnstile<T>(
  token: string,
  clear: () => void,
  reset: () => void,
  submit: (token?: string) => Promise<T>,
) {
  clear()
  try {
    return await submit(token || undefined)
  } finally {
    if (token) reset()
  }
}

export function useTurnstile() {
  const current = useRef('')
  const resetRef = useRef<() => void>(null)
  const [ready, setReady] = useState(false)
  const onTokenChange = useCallback((token: string) => {
    current.current = token
    setReady(Boolean(token))
  }, [])

  function run<T>(submit: (token?: string) => Promise<T>, required = turnstileEnabled) {
    const token = current.current
    if (required && !token) throw new Error('Veuillez compléter la vérification anti-bot.')
    return submitWithTurnstile(token, () => onTokenChange(''), () => resetRef.current?.(), submit)
  }

  return { ready, run, widget: { onTokenChange, resetRef } }
}
