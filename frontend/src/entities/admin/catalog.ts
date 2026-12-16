import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'

export type AdminCategory = {
  id: number
  parent_id: number | null
  slug: string
  name: string
  description: string | null
  is_active: boolean
  product_count: number
  active_children_count: number
  updated_at: string
}

export type AdminCategoryNode = AdminCategory & { children: AdminCategoryNode[] }
export type StaffBrand = {
  id: number
  slug: string
  name: string
  is_active: boolean
  product_count: number
  updated_at: string
}
export type StaffBrandPage = { items: StaffBrand[]; total: number; page: number; page_size: number }
export type CategoryInput = {
  name: string
  slug: string
  description?: string | null
  parent_id?: number | null
}
export type BrandInput = { name: string; slug: string }

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max
const slug = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))
const invalid = (): never => {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные справочника.')
}

export function parseAdminCategory(value: unknown): AdminCategory {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !(value.parent_id === null || positiveInteger(value.parent_id)) ||
    !slug(value.slug) ||
    !text(value.name, 100) ||
    !(
      value.description === null ||
      (typeof value.description === 'string' && value.description.length <= 1000)
    ) ||
    typeof value.is_active !== 'boolean' ||
    !nonNegativeInteger(value.product_count) ||
    !nonNegativeInteger(value.active_children_count) ||
    !timestamp(value.updated_at)
  )
    return invalid()
  return {
    id: value.id,
    parent_id: value.parent_id,
    slug: value.slug,
    name: value.name.trim(),
    description: value.description?.trim() || null,
    is_active: value.is_active,
    product_count: value.product_count,
    active_children_count: value.active_children_count,
    updated_at: value.updated_at,
  }
}

export function parseAdminCategories(value: unknown): AdminCategory[] {
  if (!record(value) || !Array.isArray(value.items)) return invalid()
  const items = value.items.map(parseAdminCategory)
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    new Set(items.map((item) => item.slug)).size !== items.length
  )
    return invalid()
  const ids = new Set(items.map((item) => item.id))
  if (items.some((item) => item.parent_id !== null && !ids.has(item.parent_id))) return invalid()
  return items
}

export function buildAdminCategoryTree(items: AdminCategory[]): AdminCategoryNode[] {
  const nodes = new Map(
    items.map((item) => [item.id, { ...item, children: [] as AdminCategoryNode[] }]),
  )
  const roots: AdminCategoryNode[] = []
  for (const node of nodes.values()) {
    if (node.parent_id === null) roots.push(node)
    else nodes.get(node.parent_id)?.children.push(node)
  }
  const pending = [...roots]
  let visited = 0
  while (pending.length) {
    const node = pending.pop()!
    visited += 1
    pending.push(...node.children)
  }
  if (visited !== items.length) return invalid()
  return roots
}

function parseBrand(value: unknown): StaffBrand {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !slug(value.slug) ||
    !text(value.name, 100) ||
    typeof value.is_active !== 'boolean' ||
    !nonNegativeInteger(value.product_count) ||
    !timestamp(value.updated_at)
  )
    return invalid()
  return {
    id: value.id,
    slug: value.slug,
    name: value.name.trim(),
    is_active: value.is_active,
    product_count: value.product_count,
    updated_at: value.updated_at,
  }
}

export function parseStaffBrandPage(
  value: unknown,
  page: number,
  pageSize: number,
): StaffBrandPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    !nonNegativeInteger(value.total) ||
    value.page !== page ||
    value.page_size !== pageSize
  )
    return invalid()
  const expected = Math.min(pageSize, Math.max(0, value.total - (page - 1) * pageSize))
  if (value.items.length !== expected) return invalid()
  const items = value.items.map(parseBrand)
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid()
  return { items, total: value.total, page, page_size: pageSize }
}

export const adminCategoriesKey = [...privateQueryKey, 'admin', 'categories'] as const
export const adminCategoriesQuery = queryOptions({
  queryKey: adminCategoriesKey,
  queryFn: async ({ signal }) =>
    parseAdminCategories(await api.request('/admin/categories', { signal })),
  refetchOnMount: 'always',
})

export const staffBrandsKey = [...privateQueryKey, 'staff', 'brands'] as const
export const staffBrandsQuery = (page: number, search = '', pageSize = 10) =>
  queryOptions({
    queryKey: [...staffBrandsKey, { page, search, pageSize }] as const,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
      if (search) query.set('q', search)
      return parseStaffBrandPage(
        await api.request('/staff/brands', { query, signal }),
        page,
        pageSize,
      )
    },
    refetchOnMount: 'always',
  })

export async function saveAdminCategory(input: CategoryInput, id?: number) {
  return parseAdminCategory(
    await (id
      ? api.request(`/admin/categories/${id}`, { method: 'PUT', body: input })
      : api.request('/admin/categories', { method: 'POST', body: input })),
  )
}

export async function changeAdminCategoryState(id: number, command: 'archive' | 'restore') {
  return parseAdminCategory(
    await api.request(`/admin/categories/${id}/${command}`, { method: 'POST' }),
  )
}

export async function saveStaffBrand(input: BrandInput, id?: number) {
  return parseBrand(
    await (id
      ? api.request(`/staff/brands/${id}`, { method: 'PUT', body: input })
      : api.request('/staff/brands', { method: 'POST', body: input })),
  )
}

export async function changeStaffBrandState(id: number, command: 'archive' | 'restore') {
  return parseBrand(await api.request(`/staff/brands/${id}/${command}`, { method: 'POST' }))
}

export async function deleteAdminCategory(id: number): Promise<void> {
  await api.request(`/admin/categories/${id}`, { method: 'DELETE' })
}

export async function deleteStaffBrand(id: number): Promise<void> {
  await api.request(`/staff/brands/${id}`, { method: 'DELETE' })
}
