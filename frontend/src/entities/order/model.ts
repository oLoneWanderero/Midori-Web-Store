import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'

export const orderStatuses = [
  'NEW',
  'ASSEMBLING',
  'READY',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
] as const
export type OrderStatus = (typeof orderStatuses)[number]

export type PublicOrderItem = {
  name: string
  quantity: number
  unit_price: string
  line_total: string
}

export type PublicOrder = {
  public_id: string
  status: OrderStatus
  created_at: string
  reserved_until: string | null
  items: PublicOrderItem[]
  total_quantity: number
  total: string
  currency: 'RUB'
}

const orderStatusSet = new Set<OrderStatus>(orderStatuses)
const publicIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const moneyPattern = /^\d{1,10}\.\d{2}$/
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const money = (value: unknown): value is string =>
  typeof value === 'string' && moneyPattern.test(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const moneyKopecks = (value: string) => {
  const [rubles, kopecks] = value.split('.')
  return Number(rubles) * 100 + Number(kopecks)
}

export function isPublicOrderId(value: unknown): value is string {
  return typeof value === 'string' && publicIdPattern.test(value)
}

function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' && timestampPattern.test(value) && Number.isFinite(Date.parse(value))
  )
}

function invalidOrder(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные заказа.')
}

export function parsePublicOrder(value: unknown): PublicOrder {
  if (
    !record(value) ||
    !isPublicOrderId(value.public_id) ||
    typeof value.status !== 'string' ||
    !orderStatusSet.has(value.status as OrderStatus) ||
    !timestamp(value.created_at) ||
    !(value.reserved_until === null || timestamp(value.reserved_until)) ||
    !Array.isArray(value.items) ||
    value.items.length === 0 ||
    !positiveInteger(value.total_quantity) ||
    !money(value.total) ||
    value.currency !== 'RUB'
  )
    return invalidOrder()

  const items = value.items.map((item): PublicOrderItem => {
    if (
      !record(item) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      item.name.length > 200 ||
      !positiveInteger(item.quantity) ||
      item.quantity > 99 ||
      !money(item.unit_price) ||
      !money(item.line_total)
    )
      return invalidOrder()
    if (moneyKopecks(item.unit_price) * item.quantity !== moneyKopecks(item.line_total))
      return invalidOrder()
    return {
      name: item.name.trim(),
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
    }
  })
  if (items.reduce((sum, item) => sum + item.quantity, 0) !== value.total_quantity)
    return invalidOrder()
  if (
    items.reduce((sum, item) => sum + moneyKopecks(item.line_total), 0) !==
    moneyKopecks(value.total)
  )
    return invalidOrder()

  return {
    public_id: value.public_id,
    status: value.status as OrderStatus,
    created_at: value.created_at,
    reserved_until: value.reserved_until,
    items,
    total_quantity: value.total_quantity,
    total: value.total,
    currency: 'RUB',
  }
}

export async function getPublicOrder(publicId: string, signal?: AbortSignal): Promise<PublicOrder> {
  if (!isPublicOrderId(publicId)) throw new ApiError('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
  const order = parsePublicOrder(
    await api.request(`/orders/public/${publicId}`, { ...(signal ? { signal } : {}) }),
  )
  if (order.public_id.toLowerCase() !== publicId.toLowerCase()) return invalidOrder()
  return order
}

export const publicOrderQueryKey = (publicId: string) => ['orders', 'public', publicId] as const
export const publicOrderQuery = (publicId: string) =>
  queryOptions({
    queryKey: publicOrderQueryKey(publicId),
    queryFn: ({ signal }) => getPublicOrder(publicId, signal),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })
