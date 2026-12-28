// Access tokens deliberately live only in this JavaScript module. The refresh
// token is an HttpOnly cookie and must never be exposed to the browser runtime.
let inMemoryAccessToken = ''

export function isStoredAccessTokenValid(token?: string | null) {
  if (typeof token !== 'string' || token.trim() === '') return false

  const parts = token.trim().split('.')
  if (parts.length !== 3) return false

  try {
    const payloadSegment = parts[1]
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(parts[1].length / 4) * 4, '=')
    const payload = JSON.parse(atob(payloadSegment))
    return typeof payload?.exp === 'number' && payload.exp * 1000 > Date.now()
  } catch {
    return false
  }
}

export function purgeLegacyStoredTokens() {
  if (typeof window === 'undefined') return
  for (const storage of [window.sessionStorage, window.localStorage]) {
    for (const key of ['access_token', 'refresh_token', 'accessToken', 'refreshToken']) {
      storage.removeItem(key)
    }
  }
}

export function getStoredAccessToken() {
  return inMemoryAccessToken
}

export function saveStoredTokens(accessToken: string) {
  inMemoryAccessToken = accessToken.trim()
}

export function clearStoredTokens() {
  inMemoryAccessToken = ''
}
