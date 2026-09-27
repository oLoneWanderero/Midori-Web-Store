import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFixtureTransport } from './transport'

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown>>
}

describe('catalog fixture transport', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
  })

  it('keeps categories and filters available in the error scenario', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport('error')
    const filtersRequest = transport(new URL('http://localhost/api/v1/products/filters'))
    const productsRequest = transport(new URL('http://localhost/api/v1/products?page=1&page_size=12'))
    await vi.runAllTimersAsync()
    const filters = await filtersRequest
    const products = await productsRequest
    expect(filters.status).toBe(200)
    expect(await json(filters)).toMatchObject({ brands: expect.any(Array), countries: expect.any(Array) })
    expect(products.status).toBe(503)
  })

  it('returns an empty page and a missing detail in the empty scenario', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport('empty')
    const productsRequest = transport(new URL('http://localhost/api/v1/products?page=1&page_size=12'))
    const detailRequest = transport(new URL('http://localhost/api/v1/products/vitamin-c-aki-16'))
    await vi.runAllTimersAsync()
    const products = await productsRequest
    const detail = await detailRequest
    expect(await json(products)).toMatchObject({ items: [], total: 0, page: 1, page_size: 12 })
    expect(detail.status).toBe(404)
  })

  it('aborts a slow request without waiting for its timer', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport('slow')
    const controller = new AbortController()
    const request = transport(new URL('http://localhost/api/v1/products?page=1&page_size=12'), { signal: controller.signal })
    controller.abort()
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects unsupported methods and endpoints without forwarding them', async () => {
    const transport = createFixtureTransport()
    expect((await transport(new URL('http://localhost/api/v1/orders'))).status).toBe(501)
    expect((await transport(new URL('http://localhost/api/v1/products'), { method: 'POST' })).status).toBe(405)
  })

  it('keeps cart state across protected cart requests', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => { await vi.runAllTimersAsync(); return request }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    const added = await settle(transport(new URL('http://localhost/api/v1/cart/items'), { method: 'POST', headers, body: JSON.stringify({ sku_id: 21, quantity: 2 }) }))
    expect(await json(added)).toMatchObject({ total_quantity: 2, total: '510.00', currency: 'RUB', items: [{ sku_id: 21, quantity: 2, unit_price: '255.00', line_total: '510.00', available: true }] })
    const updated = await settle(transport(new URL('http://localhost/api/v1/cart/items/21'), { method: 'PATCH', headers, body: JSON.stringify({ quantity: 3 }) }))
    expect(await json(updated)).toMatchObject({ total_quantity: 3, total: '765.00', items: [{ quantity: 3, line_total: '765.00' }] })
    const cleared = await settle(transport(new URL('http://localhost/api/v1/cart'), { method: 'DELETE', headers }))
    expect(await json(cleared)).toEqual({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
  })

  it('returns a conflict without changing the last accepted quantity', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => { await vi.runAllTimersAsync(); return request }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(transport(new URL('http://localhost/api/v1/cart/items'), { method: 'POST', headers, body: JSON.stringify({ sku_id: 21, quantity: 5 }) }))
    const conflict = await settle(transport(new URL('http://localhost/api/v1/cart/items/21'), { method: 'PATCH', headers, body: JSON.stringify({ quantity: 6 }) }))
    expect(conflict.status).toBe(409)
    expect(await json(conflict)).toMatchObject({ error: { code: 'QUANTITY_CONFLICT' } })
    const current = await settle(transport(new URL('http://localhost/api/v1/cart')))
    expect(await json(current)).toMatchObject({ total_quantity: 5, total: '1275.00', items: [{ quantity: 5 }] })
  })

  it('restores the fixture cart when the application transport is recreated', async () => {
    vi.useFakeTimers()
    let storedValue: string | null = null
    const storage = {
      getItem: vi.fn(() => storedValue),
      setItem: vi.fn((_key: string, value: string) => { storedValue = value }),
      removeItem: vi.fn(() => { storedValue = null }),
    }
    const settle = async (request: Promise<Response>) => { await vi.runAllTimersAsync(); return request }
    const firstTransport = createFixtureTransport('success', storage)
    await settle(firstTransport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(firstTransport(new URL('http://localhost/api/v1/cart/items'), { method: 'POST', headers, body: JSON.stringify({ sku_id: 21, quantity: 2 }) }))

    const reloadedTransport = createFixtureTransport('success', storage)
    const restored = await settle(reloadedTransport(new URL('http://localhost/api/v1/cart')))
    expect(await json(restored)).toMatchObject({ total_quantity: 2, total: '510.00', items: [{ sku_id: 21, quantity: 2 }] })
  })
})
