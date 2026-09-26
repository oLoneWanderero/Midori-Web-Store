import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFixtureTransport } from './transport'

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown>>
}

describe('catalog fixture transport', () => {
  afterEach(() => vi.useRealTimers())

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
    expect((await transport(new URL('http://localhost/api/v1/products'), { method: 'POST' })).status).toBe(501)
  })
})
