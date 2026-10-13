import type { Schema } from '../../shared/api/contract'
import { queryOptions } from '@tanstack/react-query'
import type { UserRole } from '../user/model'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'

export const adminUserRoles = ['CUSTOMER', 'STAFF', 'ADMIN'] as const satisfies readonly UserRole[]
export type AdminUser = Schema<'AdminUserResponse'>
export type AdminUserPage = Schema<'StaffPage_AdminUserResponse_'>

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))
const invalid = (): never => {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные пользователей.')
}

export function parseAdminUser(value: unknown): AdminUser {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 100 ||
    typeof value.email !== 'string' ||
    value.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) ||
    typeof value.role !== 'string' ||
    !adminUserRoles.includes(value.role as UserRole) ||
    typeof value.is_blocked !== 'boolean' ||
    !timestamp(value.created_at) ||
    !timestamp(value.updated_at)
  )
    return invalid()
  return {
    id: value.id,
    name: value.name.trim(),
    email: value.email,
    role: value.role as UserRole,
    is_blocked: value.is_blocked,
    created_at: value.created_at,
    updated_at: value.updated_at,
  }
}

export function parseAdminUserPage(value: unknown, page: number, pageSize: number): AdminUserPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    !Number.isSafeInteger(value.total) ||
    Number(value.total) < 0 ||
    value.page !== page ||
    value.page_size !== pageSize
  )
    return invalid()
  const expected = Math.min(pageSize, Math.max(0, Number(value.total) - (page - 1) * pageSize))
  if (value.items.length !== expected) return invalid()
  const items = value.items.map(parseAdminUser)
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid()
  return { items, total: Number(value.total), page, page_size: pageSize }
}

export const adminUsersKey = [...privateQueryKey, 'admin', 'users'] as const
export const adminUsersQuery = (
  page: number,
  search = '',
  role = '',
  blocked = '',
  pageSize = 10,
) =>
  queryOptions({
    queryKey: [...adminUsersKey, { page, search, role, blocked, pageSize }] as const,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
      if (search) query.set('q', search)
      if (role) query.set('role', role)
      if (blocked) query.set('status', blocked)
      return parseAdminUserPage(
        await api.request('/admin/users', { query, signal }),
        page,
        pageSize,
      )
    },
    refetchOnMount: 'always',
  })

export async function changeAdminUserRole(id: number, role: UserRole) {
  return parseAdminUser(
    await api.request('/admin/users/{user_id}/role', {
      params: { user_id: String(id) },
      method: 'PATCH',
      body: { role },
    }),
  )
}

export async function changeAdminUserBlock(id: number, command: 'block' | 'unblock') {
  return parseAdminUser(
    await api.request(`/admin/users/{user_id}/${command}`, {
      params: { user_id: String(id) },
      method: 'POST',
    }),
  )
}
