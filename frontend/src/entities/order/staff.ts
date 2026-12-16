import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'
import { isPublicOrderId, orderStatuses, parsePublicOrder } from './model'
import type { OrderStatus, PublicOrder } from './model'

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

export type StaffOrderItem = {
  sku_id: number
  article: string
  name: string
  quantity: number
  unit_price: string
  line_total: string
}

export type StaffOrderHistoryEntry = {
  id: number
  status: OrderStatus
  created_at: string
  actor_type: 'CUSTOMER' | 'STAFF' | 'SYSTEM'
  actor_name: string | null
}

export type StaffOrder = Omit<PublicOrder, 'items'> & {
  id: number
  customer_name: string
  phone: string
  email: string | null
  comment: string | null
  payment_method: 'PAY_ON_PICKUP'
  fulfillment_method: 'PICKUP'
  items: StaffOrderItem[]
  history: StaffOrderHistoryEntry[]
  available_actions?: StaffOrderCommand[]
}

export const staffOrderCommands = ['start-assembling', 'mark-ready', 'complete', 'cancel'] as const
export type StaffOrderCommand = (typeof staffOrderCommands)[number]

const commandStatus: Record<StaffOrderCommand, { from: OrderStatus; to: OrderStatus }> = {
  'start-assembling': { from: 'NEW', to: 'ASSEMBLING' },
  'mark-ready': { from: 'ASSEMBLING', to: 'READY' },
  complete: { from: 'READY', to: 'COMPLETED' },
  cancel: { from: 'NEW', to: 'CANCELLED' },
}

const statusSet = new Set<OrderStatus>(orderStatuses)
const moneyPattern = /^\d{1,18}\.\d{2}$/
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && timestampPattern.test(value) && Number.isFinite(Date.parse(value))
const nullableText = (value: unknown, limit: number): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= limit)

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные заказов.')
}

function parseSummary(value: unknown): StaffOrderSummary {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !isPublicOrderId(value.public_id) ||
    typeof value.status !== 'string' ||
    !statusSet.has(value.status as OrderStatus) ||
    !timestamp(value.created_at) ||
    !(value.reserved_until === null || timestamp(value.reserved_until)) ||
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

export function parseStaffOrderPage(
  value: unknown,
  requestedPage: number,
  pageSize: number,
): StaffOrderPage {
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

export function isStaffOrderId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{0,18}$/.test(value) &&
    Number.isSafeInteger(Number(value))
  )
}

export function parseStaffOrder(value: unknown): StaffOrder {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !Array.isArray(value.items) ||
    !Array.isArray(value.history) ||
    value.history.length === 0 ||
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
  const items = value.items.map((item, index): StaffOrderItem => {
    if (
      !record(item) ||
      !positiveInteger(item.sku_id) ||
      typeof item.article !== 'string' ||
      !item.article.trim() ||
      item.article.length > 100
    )
      return invalid()
    const parsed = publicOrder.items[index]
    if (
      !parsed ||
      parsed.name !== item.name ||
      parsed.quantity !== item.quantity ||
      parsed.unit_price !== item.unit_price ||
      parsed.line_total !== item.line_total
    )
      return invalid()
    return { sku_id: item.sku_id, article: item.article.trim(), ...parsed }
  })
  if (new Set(items.map((item) => item.sku_id)).size !== items.length) return invalid()

  const history = value.history.map((entry): StaffOrderHistoryEntry => {
    if (
      !record(entry) ||
      !positiveInteger(entry.id) ||
      typeof entry.status !== 'string' ||
      !statusSet.has(entry.status as OrderStatus) ||
      !timestamp(entry.created_at) ||
      !['CUSTOMER', 'STAFF', 'SYSTEM'].includes(String(entry.actor_type)) ||
      !(
        entry.actor_name === null ||
        (typeof entry.actor_name === 'string' &&
          entry.actor_name.trim().length > 0 &&
          entry.actor_name.length <= 100)
      )
    )
      return invalid()
    if (entry.actor_type === 'SYSTEM' && entry.actor_name !== null) return invalid()
    if (entry.actor_type !== 'SYSTEM' && entry.actor_name === null) return invalid()
    return {
      id: entry.id,
      status: entry.status as OrderStatus,
      created_at: entry.created_at,
      actor_type: entry.actor_type as StaffOrderHistoryEntry['actor_type'],
      actor_name: entry.actor_name?.trim() ?? null,
    }
  })
  if (
    new Set(history.map((entry) => entry.id)).size !== history.length ||
    history.some(
      (entry, index) =>
        index > 0 && Date.parse(entry.created_at) < Date.parse(history[index - 1]!.created_at),
    ) ||
    history[0]?.status !== 'NEW' ||
    Date.parse(history[0].created_at) !== Date.parse(publicOrder.created_at) ||
    history.at(-1)?.status !== publicOrder.status
  )
    return invalid()

  let availableActions: StaffOrderCommand[] | undefined
  if (value.available_actions !== undefined) {
    if (
      !Array.isArray(value.available_actions) ||
      value.available_actions.some(
        (action: unknown) =>
          typeof action !== 'string' ||
          !staffOrderCommands.includes(action as StaffOrderCommand) ||
          !canRunStaffOrderCommand(publicOrder.status, action as StaffOrderCommand),
      ) ||
      new Set(value.available_actions).size !== value.available_actions.length
    )
      return invalid()
    availableActions = value.available_actions as StaffOrderCommand[]
  }

  return {
    ...publicOrder,
    id: value.id,
    customer_name: value.customer_name.trim(),
    phone: value.phone,
    email: value.email,
    comment: value.comment,
    payment_method: 'PAY_ON_PICKUP',
    fulfillment_method: 'PICKUP',
    items,
    history,
    ...(availableActions ? { available_actions: [...availableActions] } : {}),
  }
}

export const staffOrdersQueryKey = [...privateQueryKey, 'staff', 'orders'] as const
export const staffOrdersQuery = (page: number, status?: OrderStatus, pageSize = 10) =>
  queryOptions({
    queryKey: [...staffOrdersQueryKey, { page, pageSize, status: status ?? 'ALL' }] as const,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
      if (status) query.set('status', status)
      return parseStaffOrderPage(
        await api.request('/staff/orders', { query, signal }),
        page,
        pageSize,
      )
    },
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })

export const staffOrderQueryKey = (orderId: string) =>
  [...staffOrdersQueryKey, 'detail', orderId] as const
export const staffOrderQuery = (orderId: string) =>
  queryOptions({
    queryKey: staffOrderQueryKey(orderId),
    queryFn: async ({ signal }) => {
      if (!isStaffOrderId(orderId)) throw new ApiError('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
      const order = parseStaffOrder(await api.request(`/staff/orders/${orderId}`, { signal }))
      if (String(order.id) !== orderId) return invalid()
      return order
    },
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })

export function canRunStaffOrderCommand(
  status: OrderStatus,
  command: StaffOrderCommand,
  availableActions?: readonly StaffOrderCommand[],
) {
  if (availableActions && !availableActions.includes(command)) return false
  if (command === 'cancel') return status === 'NEW' || status === 'ASSEMBLING' || status === 'READY'
  return commandStatus[command].from === status
}

export function staffOrderCommandResultStatus(command: StaffOrderCommand) {
  return commandStatus[command].to
}

export async function runStaffOrderCommand(
  orderId: string,
  command: StaffOrderCommand,
): Promise<StaffOrder> {
  if (!isStaffOrderId(orderId)) throw new ApiError('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
  const order = parseStaffOrder(
    await api.request(`/staff/orders/${orderId}/${command}`, { method: 'POST' }),
  )
  if (String(order.id) !== orderId || order.status !== staffOrderCommandResultStatus(command))
    return invalid()
  return order
}
