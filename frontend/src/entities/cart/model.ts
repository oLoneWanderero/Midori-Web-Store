import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'

export type CartItem = {
  sku_id: number
  product_slug: string
  name: string
  image_url: string | null
  quantity: number
  unit_price: string
  line_total: string
  available: boolean
}

export type Cart = {
  items: CartItem[]
  total_quantity: number
  total: string
  currency: 'RUB'
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const money = (value: unknown): value is string =>
  typeof value === 'string' && /^\d+\.\d{2}$/.test(value)
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные корзины.')
}

function imageUrl(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !value.trim() || /\s/.test(value)) return invalid()
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return value
  } catch {
    return invalid()
  }
  return invalid()
}

export function parseCart(value: unknown): Cart {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    typeof value.total_quantity !== 'number' ||
    !Number.isSafeInteger(value.total_quantity) ||
    value.total_quantity < 0 ||
    !money(value.total) ||
    value.currency !== 'RUB'
  )
    return invalid()
  const skuIds = new Set<number>()
  const items = (value.items as unknown[]).map((item): CartItem => {
    if (
      !record(item) ||
      !positiveInteger(item.sku_id) ||
      skuIds.has(item.sku_id) ||
      !text(item.product_slug) ||
      !slugPattern.test(item.product_slug) ||
      !text(item.name) ||
      !positiveInteger(item.quantity) ||
      item.quantity > 99 ||
      !money(item.unit_price) ||
      !money(item.line_total) ||
      typeof item.available !== 'boolean'
    )
      return invalid()
    skuIds.add(item.sku_id)
    return {
      sku_id: item.sku_id,
      product_slug: item.product_slug,
      name: item.name,
      image_url: imageUrl(item.image_url),
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
      available: item.available,
    }
  })
  if (items.reduce((sum, item) => sum + item.quantity, 0) !== value.total_quantity) return invalid()
  return { items, total_quantity: value.total_quantity, total: value.total, currency: 'RUB' }
}

export const cartQueryKey = ['cart'] as const
export const cartQuery = queryOptions({
  queryKey: cartQueryKey,
  queryFn: async ({ signal }) => parseCart(await api.request('/cart', { signal })),
})

async function changeCart(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
  signal?: AbortSignal,
) {
  return parseCart(
    await api.request(path, {
      method,
      ...(body === undefined ? {} : { body }),
      ...(signal ? { signal } : {}),
    }),
  )
}

export const addCartItem = (skuId: number, quantity: number, signal?: AbortSignal) =>
  changeCart('/cart/items', 'POST', { sku_id: skuId, quantity }, signal)
export const updateCartItem = (skuId: number, quantity: number, signal?: AbortSignal) =>
  changeCart(`/cart/items/${skuId}`, 'PATCH', { quantity }, signal)
export const removeCartItem = (skuId: number, signal?: AbortSignal) =>
  changeCart(`/cart/items/${skuId}`, 'DELETE', undefined, signal)
export const clearCart = (signal?: AbortSignal) => changeCart('/cart', 'DELETE', undefined, signal)
