import type { Transport } from '../client'
import { categoryFixture } from './categories'
import { filterFixture, fixtureProductDetail, fixtureProductPage, productFixtures } from './products'

export type CatalogScenario = 'success' | 'empty' | 'error' | 'slow'
type FixtureCartStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const fixtureQuantityLimit = (productId: number) => 3 + (productId % 3)
const fixtureCartStorageKey = 'midori:fixture-cart:v1'

function multiplyMoney(value: string, quantity: number) {
  const [rubles, kopecks] = value.split('.')
  const totalKopecks = (Number(rubles) * 100 + Number(kopecks)) * quantity
  return `${Math.floor(totalKopecks / 100)}.${String(totalKopecks % 100).padStart(2, '0')}`
}

function error(code: string, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status })
}

function requestBody(init?: RequestInit): Record<string, unknown> | undefined {
  if (typeof init?.body !== 'string') return undefined
  try {
    const value = JSON.parse(init.body) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function storedCart(storage?: FixtureCartStorage) {
  const cart = new Map<number, number>()
  if (!storage) return cart
  try {
    const value = JSON.parse(storage.getItem(fixtureCartStorageKey) ?? '[]') as unknown
    if (!Array.isArray(value)) return cart
    for (const entry of value) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [skuId, quantity] = entry
      const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
      if (product && typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= fixtureQuantityLimit(product.id)) cart.set(skuId, quantity)
    }
  } catch { try { storage.removeItem(fixtureCartStorageKey) } catch { /* Storage can be disabled by the browser. */ } }
  return cart
}

export function createFixtureTransport(scenario: CatalogScenario = 'success', storage?: FixtureCartStorage): Transport {
  const cart = storedCart(storage)
  const persistCart = () => {
    if (!storage) return
    try {
      if (cart.size === 0) storage.removeItem(fixtureCartStorageKey)
      else storage.setItem(fixtureCartStorageKey, JSON.stringify([...cart]))
    } catch { /* The fixture remains usable in memory when storage is unavailable. */ }
  }
  const cartResponse = () => {
    const items = [...cart].map(([skuId, quantity]) => {
      const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)!
      return {
        sku_id: skuId,
        product_slug: product.slug,
        name: product.name,
        image_url: product.image_url,
        quantity,
        unit_price: product.price,
        line_total: multiplyMoney(product.price, quantity),
        available: product.active && product.available,
      }
    })
    const totalKopecks = items.reduce((sum, item) => {
      const [rubles, kopecks] = item.line_total.split('.')
      return sum + Number(rubles) * 100 + Number(kopecks)
    }, 0)
    return Response.json({
      items,
      total_quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      total: `${Math.floor(totalKopecks / 100)}.${String(totalKopecks % 100).padStart(2, '0')}`,
      currency: 'RUB',
    })
  }

  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const method = init?.method ?? 'GET'
    const categories = url.pathname.endsWith('/categories')
    const filters = url.pathname.endsWith('/products/filters')
    const products = url.pathname.endsWith('/products')
    const detailMatch = filters ? null : url.pathname.match(/\/products\/([a-z0-9]+(?:-[a-z0-9]+)*)$/)
    const csrf = url.pathname.endsWith('/auth/csrf')
    const cartRoot = url.pathname.endsWith('/cart')
    const cartItems = url.pathname.endsWith('/cart/items')
    const cartItemMatch = url.pathname.match(/\/cart\/items\/(\d+)$/)
    if (!categories && !filters && !products && !detailMatch && !csrf && !cartRoot && !cartItems && !cartItemMatch) {
      return Response.json({ error: { code: 'NOT_IMPLEMENTED', message: 'Тестовый ответ не задан.' } }, { status: 501 })
    }
    const signal = init?.signal
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')) }
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, scenario === 'slow' ? 3000 : 250)
      signal?.addEventListener('abort', abort, { once: true })
    })
    if (csrf) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (typeof document !== 'undefined') document.cookie = 'csrf_token=fixture-csrf-token; Path=/; SameSite=Lax'
      return new Response(null, { status: 204 })
    }
    if (cartRoot || cartItems || cartItemMatch) {
      if (method !== 'GET' && new Headers(init?.headers).get('X-CSRF-Token') !== 'fixture-csrf-token') return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (cartRoot && method === 'GET') return cartResponse()
      if (cartRoot && method === 'DELETE') { cart.clear(); persistCart(); return cartResponse() }
      if (cartItems && method === 'POST') {
        const body = requestBody(init)
        const skuId = body?.sku_id
        const quantity = body?.quantity
        if (typeof skuId !== 'number' || !Number.isSafeInteger(skuId) || typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) return error('VALIDATION_ERROR', 'Проверьте товар и количество.', 422)
        const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
        if (!product) return error('SKU_NOT_FOUND', 'Товар не найден.', 404)
        if (!product.active || !product.available) return error('SKU_UNAVAILABLE', 'Товар недоступен.', 409)
        const nextQuantity = (cart.get(skuId) ?? 0) + quantity
        if (nextQuantity > fixtureQuantityLimit(product.id)) return error('QUANTITY_CONFLICT', 'Нельзя добавить выбранное количество.', 409)
        cart.set(skuId, nextQuantity)
        persistCart()
        return cartResponse()
      }
      if (cartItemMatch && method === 'PATCH') {
        const skuId = Number(cartItemMatch[1])
        const quantity = requestBody(init)?.quantity
        if (!cart.has(skuId)) return error('CART_ITEM_NOT_FOUND', 'Позиция корзины не найдена.', 404)
        if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) return error('VALIDATION_ERROR', 'Проверьте количество.', 422)
        const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
        if (!product) return error('SKU_NOT_FOUND', 'Товар не найден.', 404)
        if (!product.active || !product.available) return error('SKU_UNAVAILABLE', 'Товар недоступен.', 409)
        if (quantity > fixtureQuantityLimit(product.id)) return error('QUANTITY_CONFLICT', 'Нельзя установить выбранное количество.', 409)
        cart.set(skuId, quantity)
        persistCart()
        return cartResponse()
      }
      if (cartItemMatch && method === 'DELETE') {
        cart.delete(Number(cartItemMatch[1]))
        persistCart()
        return cartResponse()
      }
      return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
    }
    if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
    if (scenario === 'error' && (products || detailMatch)) return Response.json({ error: { code: 'UNAVAILABLE', message: 'Не удалось загрузить товары.' } }, { status: 503 })
    if (categories) return Response.json(categoryFixture)
    if (filters) return Response.json(filterFixture)
    if (detailMatch) {
      const detail = scenario === 'empty' ? undefined : fixtureProductDetail(detailMatch[1]!)
      return detail ? Response.json(detail) : Response.json({ error: { code: 'NOT_FOUND', message: 'Товар не найден.' } }, { status: 404 })
    }
    return Response.json(fixtureProductPage(url.searchParams, scenario === 'empty'))
  }
}
