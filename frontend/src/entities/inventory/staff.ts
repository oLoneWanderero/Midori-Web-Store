import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'

export const stockMovementTypes = ['RECEIPT', 'SALE', 'WRITE_OFF', 'ADJUSTMENT'] as const
export type StockMovementType = (typeof stockMovementTypes)[number]

export type StaffInventoryItem = {
  sku_id: number
  product_id: number
  product_name: string
  product_slug: string
  image_url: string | null
  article: string
  is_active: boolean
  on_hand: number
  reserved: number
  available: number
  updated_at: string
}

export type StaffInventoryPage = {
  items: StaffInventoryItem[]
  total: number
  page: number
  page_size: number
}
export type StaffStockMovement = {
  id: number
  sku_id: number
  type: StockMovementType
  quantity: number
  employee_name: string
  order_id: number | null
  reason: string
  created_at: string
}
export type StaffStockMovementPage = {
  items: StaffStockMovement[]
  total: number
  page: number
  page_size: number
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))
const safeImageUrl = (value: unknown): value is string =>
  typeof value === 'string' &&
  (/^\/[a-zA-Z0-9/_-]+(?:\.[a-zA-Z0-9]+)?$/.test(value) || /^https:\/\//.test(value))

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать складские данные.')
}

export function parseStaffInventoryItem(value: unknown): StaffInventoryItem {
  if (
    !record(value) ||
    !positiveInteger(value.sku_id) ||
    !positiveInteger(value.product_id) ||
    !text(value.product_name, 200) ||
    typeof value.product_slug !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.product_slug) ||
    !(value.image_url === null || safeImageUrl(value.image_url)) ||
    !text(value.article, 100) ||
    typeof value.is_active !== 'boolean' ||
    !nonNegativeInteger(value.on_hand) ||
    !nonNegativeInteger(value.reserved) ||
    !nonNegativeInteger(value.available) ||
    value.reserved > value.on_hand ||
    value.available !== value.on_hand - value.reserved ||
    !timestamp(value.updated_at)
  )
    return invalid()
  return {
    sku_id: value.sku_id,
    product_id: value.product_id,
    product_name: value.product_name.trim(),
    product_slug: value.product_slug,
    image_url: value.image_url,
    article: value.article.trim(),
    is_active: value.is_active,
    on_hand: value.on_hand,
    reserved: value.reserved,
    available: value.available,
    updated_at: value.updated_at,
  }
}

export function parseStaffInventoryPage(
  value: unknown,
  requestedPage: number,
  pageSize: number,
): StaffInventoryPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    !nonNegativeInteger(value.total) ||
    value.page !== requestedPage ||
    value.page_size !== pageSize
  )
    return invalid()
  const expected = Math.min(pageSize, Math.max(0, value.total - (requestedPage - 1) * pageSize))
  if (value.items.length !== expected) return invalid()
  const items = value.items.map(parseStaffInventoryItem)
  if (new Set(items.map((item) => item.sku_id)).size !== items.length) return invalid()
  return { items, total: value.total, page: requestedPage, page_size: pageSize }
}

function movementType(value: unknown): StockMovementType {
  if (typeof value !== 'string' || !stockMovementTypes.includes(value as StockMovementType))
    return invalid()
  return value as StockMovementType
}

export function parseStaffStockMovementPage(
  value: unknown,
  skuId: number,
  requestedPage: number,
  pageSize: number,
): StaffStockMovementPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    !nonNegativeInteger(value.total) ||
    value.page !== requestedPage ||
    value.page_size !== pageSize
  )
    return invalid()
  const expected = Math.min(pageSize, Math.max(0, value.total - (requestedPage - 1) * pageSize))
  if (value.items.length !== expected) return invalid()
  const items = value.items.map((item): StaffStockMovement => {
    if (
      !record(item) ||
      !positiveInteger(item.id) ||
      item.sku_id !== skuId ||
      !Number.isSafeInteger(item.quantity) ||
      Number(item.quantity) === 0 ||
      !text(item.employee_name, 100) ||
      !(item.order_id === null || positiveInteger(item.order_id)) ||
      !text(item.reason, 500) ||
      !timestamp(item.created_at)
    )
      return invalid()
    return {
      id: item.id,
      sku_id: skuId,
      type: movementType(item.type),
      quantity: Number(item.quantity),
      employee_name: item.employee_name.trim(),
      order_id: item.order_id,
      reason: item.reason.trim(),
      created_at: item.created_at,
    }
  })
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid()
  return { items, total: value.total, page: requestedPage, page_size: pageSize }
}

export const staffInventoryQueryKey = [...privateQueryKey, 'staff', 'inventory'] as const
export const staffInventoryQuery = (page: number, search = '', pageSize = 10) =>
  queryOptions({
    queryKey: [...staffInventoryQueryKey, { page, pageSize, search }] as const,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
      if (search) query.set('q', search)
      return parseStaffInventoryPage(
        await api.request('/staff/inventory', { query, signal }),
        page,
        pageSize,
      )
    },
    refetchOnMount: 'always',
  })

export const staffInventoryDetailKey = (skuId: string) =>
  [...staffInventoryQueryKey, 'detail', skuId] as const
export const staffInventoryDetailQuery = (skuId: string) =>
  queryOptions({
    queryKey: staffInventoryDetailKey(skuId),
    queryFn: async ({ signal }) => {
      if (!/^[1-9]\d{0,18}$/.test(skuId))
        throw new ApiError('INVENTORY_NOT_FOUND', 'Складская позиция не найдена.', 404)
      const item = parseStaffInventoryItem(
        await api.request(`/staff/inventory/${skuId}`, { signal }),
      )
      if (String(item.sku_id) !== skuId) return invalid()
      return item
    },
    refetchOnMount: 'always',
  })

export const staffStockMovementsQuery = (skuId: number, page: number, pageSize = 10) =>
  queryOptions({
    queryKey: [...staffInventoryQueryKey, 'movements', skuId, { page, pageSize }] as const,
    queryFn: async ({ signal }) =>
      parseStaffStockMovementPage(
        await api.request(`/staff/inventory/${skuId}/movements`, {
          query: new URLSearchParams({ page: String(page), page_size: String(pageSize) }),
          signal,
        }),
        skuId,
        page,
        pageSize,
      ),
    refetchOnMount: 'always',
  })

export async function receiveStock(skuId: number, quantity: number, comment: string) {
  return parseStaffInventoryItem(
    await api.request(`/staff/inventory/${skuId}/receive`, {
      method: 'POST',
      body: { quantity, comment },
    }),
  )
}

export async function writeOffStock(skuId: number, quantity: number, reason: string) {
  return parseStaffInventoryItem(
    await api.request(`/staff/inventory/${skuId}/write-off`, {
      method: 'POST',
      body: { quantity, reason },
    }),
  )
}

export async function adjustStock(skuId: number, actualOnHand: number, reason: string) {
  return parseStaffInventoryItem(
    await api.request(`/staff/inventory/${skuId}/adjust`, {
      method: 'POST',
      body: { actual_on_hand: actualOnHand, reason },
    }),
  )
}
