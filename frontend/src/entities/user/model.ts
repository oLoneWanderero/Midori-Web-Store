import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'

export type UserRole = 'CUSTOMER' | 'STAFF' | 'ADMIN'

export type CurrentUser = {
  id: number
  name: string
  email: string
  role: UserRole
}

const roles = new Set<UserRole>(['CUSTOMER', 'STAFF', 'ADMIN'])
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные пользователя.')
}

export function parseCurrentUser(value: unknown): CurrentUser {
  if (
    !record(value) ||
    typeof value.id !== 'number' ||
    !Number.isSafeInteger(value.id) ||
    value.id <= 0 ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 100 ||
    typeof value.email !== 'string' ||
    value.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) ||
    typeof value.role !== 'string' ||
    !roles.has(value.role as UserRole)
  )
    return invalid()
  return { id: value.id, name: value.name.trim(), email: value.email, role: value.role as UserRole }
}

export async function getCurrentUser(signal?: AbortSignal): Promise<CurrentUser | null> {
  try {
    return parseCurrentUser(await api.request('/auth/me', { ...(signal ? { signal } : {}) }))
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && error.code === 'AUTH_REQUIRED')
      return null
    throw error
  }
}

export async function updateCurrentUser(values: {
  name: string
  email: string
}): Promise<CurrentUser> {
  return parseCurrentUser(
    await api.request('/me', {
      method: 'PATCH',
      body: { name: values.name.trim(), email: values.email.trim().toLowerCase() },
    }),
  )
}

export async function deleteCurrentUser(password: string): Promise<void> {
  await api.request('/me', { method: 'DELETE', body: { password } })
}

export const currentUserQueryKey = [...privateQueryKey, 'auth', 'me'] as const
export const currentUserQuery = queryOptions({
  queryKey: currentUserQueryKey,
  queryFn: ({ signal }) => getCurrentUser(signal),
  staleTime: 30_000,
})
