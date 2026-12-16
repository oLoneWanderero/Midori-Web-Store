import { orderStatuses } from '../../entities/order/model'
import type { OrderStatus } from '../../entities/order/model'

const statusSet = new Set<OrderStatus>(orderStatuses)

export function readStaffOrdersPage(value: string | null) {
  const page = Number(value ?? '1')
  return Number.isSafeInteger(page) && page > 0 ? page : 1
}

export function readStaffOrderStatus(value: string | null): OrderStatus | undefined {
  if (!value) return undefined
  const normalized = value.toUpperCase() as OrderStatus
  return statusSet.has(normalized) ? normalized : undefined
}

export function staffOrdersSearch(page: number, status?: OrderStatus) {
  const params = new URLSearchParams()
  if (status) params.set('status', status.toLowerCase())
  if (page > 1) params.set('page', String(page))
  const query = params.toString()
  return query ? `?${query}` : ''
}
