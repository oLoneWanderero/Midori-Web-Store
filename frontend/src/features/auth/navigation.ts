export type LoginReason = 'required' | 'expired' | 'signed-out'

export type LoginNavigationState = {
  returnTo: string
  catalogUrl?: string
  reason?: LoginReason
  guestCartUnavailable?: true
  accountDeleted?: true
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function safeReturnTo(value: unknown, fallback: string) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    [...value].some((character) => character.charCodeAt(0) < 32)
  )
    return fallback
  const pathname = value.split(/[?#]/, 1)[0]
  return pathname === '/login' || pathname === '/register' ? fallback : value
}

export function readLoginNavigationState(
  value: unknown,
  fallback = '/profile',
): LoginNavigationState {
  if (!isRecord(value)) return { returnTo: fallback }
  const reason =
    value.reason === 'required' || value.reason === 'expired' || value.reason === 'signed-out'
      ? value.reason
      : undefined
  const guestCartUnavailable =
    reason === 'signed-out' && value.guestCartUnavailable === true ? true : undefined
  const returnTo = safeReturnTo(value.returnTo, fallback)
  const catalogUrl = safeReturnTo(value.catalogUrl, '')
  return {
    returnTo,
    ...(/^\/products\/[^/?#]+(?:[?#]|$)/.test(returnTo) && /^\/catalog(?:[/?#]|$)/.test(catalogUrl)
      ? { catalogUrl }
      : {}),
    ...(reason ? { reason } : {}),
    ...(guestCartUnavailable ? { guestCartUnavailable } : {}),
    ...(reason === 'signed-out' && value.accountDeleted === true ? { accountDeleted: true } : {}),
  }
}
