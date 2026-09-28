import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'
import { isPublicOrderId, orderStatuses } from './model'
import type { OrderStatus } from './model'

export type StaffOrderSummary = {
  id: number
  public_id: string
  status: OrderStatus
  created_at: string
  reserved_until: string | null
  total_quantity: number
  total: string
  currency: 'RUB'
}

export type StaffOrderPage = {
  items: StaffOrderSummary[]
  total: number
  page: number
  page_size: number
}

const statusSet = new Set<OrderStatus>(orderStatuses)
const moneyPattern = /^\d{1,10}\.\d{2}$/
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const timestamp = (value: unknown): value is string => typeof value === 'string' && timestampPattern.test(value) && Number.isFinite(Date.parse(value))

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать список заказов.')
}

function parseSummary(value: unknown): StaffOrderSummary {
  if (!record(value) || !positiveInteger(value.id) || !isPublicOrderId(value.public_id)
    || typeof value.status !== 'string' || !statusSet.has(value.status as OrderStatus)
    || !timestamp(value.created_at) || !(value.reserved_until === null || timestamp(value.reserved_until))
    || !positiveInteger(value.total_quantity) || typeof value.total !== 'string' || !moneyPattern.test(value.total)
    || value.currency !== 'RUB') return invalid()
  return {
    id: value.id,
    public_id: value.public_id,
    status: value.status as OrderStatus,
    created_at: value.created_at,
    reserved_until: value.reserved_until,
    total_quantity: value.total_quantity,
    total: value.total,
    currency: 'RUB',
  }
}

export function parseStaffOrderPage(value: unknown, requestedPage: number, pageSize: number): StaffOrderPage {
  if (!record(value) || !Array.isArray(value.items) || typeof value.total !== 'number' || !Number.isSafeInteger(value.total) || value.total < 0
    || value.page !== requestedPage || value.page_size !== pageSize) return invalid()
  const expectedLength = Math.min(pageSize, Math.max(0, value.total - (requestedPage - 1) * pageSize))
  if (value.items.length !== expectedLength) return invalid()
  const items = value.items.map(parseSummary)
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid()
  return { items, total: value.total, page: requestedPage, page_size: pageSize }
}

export const staffOrdersQueryKey = [...privateQueryKey, 'staff', 'orders'] as const
export const staffOrdersQuery = (page: number, status?: OrderStatus, pageSize = 10) => queryOptions({
  queryKey: [...staffOrdersQueryKey, { page, pageSize, status: status ?? 'ALL' }] as const,
  queryFn: async ({ signal }) => {
    const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
    if (status) query.set('status', status)
    return parseStaffOrderPage(await api.request('/staff/orders', { query, signal }), page, pageSize)
  },
  refetchOnMount: 'always',
  refetchOnWindowFocus: 'always',
})
