import type { Schema } from '../../shared/api/contract'
import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'
import { isPublicOrderId, orderStatuses, parsePublicOrder } from './model'
import type { OrderStatus } from './model'

export type AccountOrderSummary = Schema<'AccountOrderSummaryResponse'>
export type AccountOrderPage = Schema<'AccountOrderPageResponse'>
// The customer detail view uses the order snapshot; the staff view shows the timeline.
export type AccountOrder = Omit<Schema<'AccountOrderResponse'>, 'history'>

export const cancellableAccountOrderStatuses = new Set<OrderStatus>(['NEW', 'ASSEMBLING', 'READY'])
export const canCancelAccountOrder = (order: Pick<AccountOrder, 'status'>) =>
  cancellableAccountOrderStatuses.has(order.status)

const statusSet = new Set<OrderStatus>(orderStatuses)
const moneyPattern = /^\d{1,18}\.\d{2}$/
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && timestampPattern.test(value) && Number.isFinite(Date.parse(value))
const nullableTimestamp = (value: unknown): value is string | null =>
  value === null || timestamp(value)
const nullableText = (value: unknown, limit: number): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= limit)

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные заказа.')
}

export function isAccountOrderId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{0,18}$/.test(value) &&
    Number.isSafeInteger(Number(value))
  )
}

function parseSummary(value: unknown): AccountOrderSummary {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !isPublicOrderId(value.public_id) ||
    typeof value.status !== 'string' ||
    !statusSet.has(value.status as OrderStatus) ||
    !timestamp(value.created_at) ||
    !nullableTimestamp(value.reserved_until) ||
    !positiveInteger(value.total_quantity) ||
    typeof value.total !== 'string' ||
    !moneyPattern.test(value.total) ||
    value.currency !== 'RUB'
  )
    return invalid()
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

export function parseAccountOrderPage(
  value: unknown,
  requestedPage: number,
  pageSize: number,
): AccountOrderPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    typeof value.total !== 'number' ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0 ||
    value.page !== requestedPage ||
    value.page_size !== pageSize
  )
    return invalid()
  const expectedLength = Math.min(
    pageSize,
    Math.max(0, value.total - (requestedPage - 1) * pageSize),
  )
  if (value.items.length !== expectedLength) return invalid()
  const items = value.items.map(parseSummary)
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid()
  return { items, total: value.total, page: requestedPage, page_size: pageSize }
}

export function parseAccountOrder(value: unknown): AccountOrder {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    typeof value.customer_name !== 'string' ||
    !value.customer_name.trim() ||
    value.customer_name.length > 100 ||
    typeof value.phone !== 'string' ||
    value.phone.length > 32 ||
    !/^\+?[\d\s()-]+$/.test(value.phone) ||
    value.phone.replace(/\D/g, '').length < 10 ||
    value.phone.replace(/\D/g, '').length > 15 ||
    !nullableText(value.email, 254) ||
    (value.email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) ||
    !nullableText(value.comment, 500) ||
    value.payment_method !== 'PAY_ON_PICKUP' ||
    value.fulfillment_method !== 'PICKUP'
  )
    return invalid()
  const publicOrder = parsePublicOrder(value)
  return {
    ...publicOrder,
    id: value.id,
    customer_name: value.customer_name.trim(),
    phone: value.phone,
    email: value.email,
    comment: value.comment,
    payment_method: 'PAY_ON_PICKUP',
    fulfillment_method: 'PICKUP',
  }
}

export const accountOrdersQueryKey = [...privateQueryKey, 'orders'] as const
export const accountOrdersQuery = (page: number, pageSize = 10) =>
  queryOptions({
    queryKey: [...accountOrdersQueryKey, { page, pageSize }] as const,
    queryFn: async ({ signal }) =>
      parseAccountOrderPage(
        await api.request('/me/orders', {
          query: new URLSearchParams({ page: String(page), page_size: String(pageSize) }),
          signal,
        }),
        page,
        pageSize,
      ),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })

export const accountOrderQueryKey = (orderId: string) =>
  [...accountOrdersQueryKey, 'detail', orderId] as const
export const accountOrderQuery = (orderId: string) =>
  queryOptions({
    queryKey: accountOrderQueryKey(orderId),
    queryFn: async ({ signal }) => {
      if (!isAccountOrderId(orderId)) throw new ApiError('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
      const order = parseAccountOrder(
        await api.request('/me/orders/{order_id}', { params: { order_id: orderId }, signal }),
      )
      if (String(order.id) !== orderId) return invalid()
      return order
    },
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })

export async function cancelAccountOrder(orderId: string): Promise<AccountOrder> {
  if (!isAccountOrderId(orderId)) throw new ApiError('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
  const order = parseAccountOrder(
    await api.request('/me/orders/{order_id}/cancel', {
      params: { order_id: orderId },
      method: 'POST',
    }),
  )
  if (String(order.id) !== orderId || order.status !== 'CANCELLED') return invalid()
  return order
}
