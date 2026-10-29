import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api } from '../../shared/api'

export type EmailRequestKind = 'email-verification' | 'password-reset'

export async function requestEmail(kind: EmailRequestKind, email: string) {
  await api.request(`/auth/${kind}/request`, {
    method: 'POST',
    body: { email: email.trim().toLowerCase() },
  })
}

export async function confirmEmail(token: string) {
  await api.request('/auth/email-verification/confirm', { method: 'POST', body: { token } })
}

export async function resetPassword(token: string, password: string) {
  await api.request('/auth/password-reset/confirm', { method: 'POST', body: { token, password } })
}

export function useEmailToken() {
  const location = useLocation()
  const navigate = useNavigate()
  const [token] = useState(() => {
    const value = new URLSearchParams(location.hash.slice(1)).get('token') ?? ''
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined
  })
  useEffect(() => {
    // Keep the bearer secret in memory, out of copied URLs and browser history.
    if (location.hash)
      void navigate(
        { pathname: location.pathname, search: location.search, hash: '' },
        { replace: true },
      )
  }, [location.hash, location.pathname, location.search, navigate])
  return token
}
