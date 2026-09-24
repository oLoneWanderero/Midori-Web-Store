import { describe, expect, it, vi } from 'vitest'
import { createApiClient } from './client'
import { ApiError } from './errors'

describe('API client', () => {
  it('uses the configured URL, query parameters and session cookies', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [] }))
    const client = createApiClient({ baseUrl: '/api/v1/', transport })
    await expect(client.request('/products', { query: new URLSearchParams({ q: 'чай' }) })).resolves.toEqual({ items: [] })
    const [url, init] = transport.mock.calls[0]!
    expect(new URL(String(url)).pathname).toBe('/api/v1/products')
    expect(new URL(String(url)).searchParams.get('q')).toBe('чай')
    expect(init?.credentials).toBe('include')
    expect(init?.redirect).toBe('error')
  })

  it('reads the current CSRF token for every mutation', async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 204 }))
    let token = 'first-token'
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => token })
    await client.request('/cart/items', { method: 'POST', body: { sku_id: 1, quantity: 2 } })
    token = 'rotated-token'
    await client.request('/cart', { method: 'DELETE' })
    expect(new Headers(transport.mock.calls[0]![1]?.headers).get('X-CSRF-Token')).toBe('first-token')
    expect(new Headers(transport.mock.calls[1]![1]?.headers).get('X-CSRF-Token')).toBe('rotated-token')
    expect(transport.mock.calls[0]![1]?.body).toBe('{"sku_id":1,"quantity":2}')
  })

  it('does not send a mutation without CSRF', async () => {
    const transport = vi.fn<typeof fetch>()
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => undefined })
    await expect(client.request('/orders', { method: 'POST' })).rejects.toMatchObject({ code: 'CSRF_REQUIRED' })
    expect(transport).not.toHaveBeenCalled()
  })

  it.each([401, 403, 409, 422])('preserves a domain error with status %i', async (status) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'DOMAIN_ERROR', message: 'Ошибка запроса', details: { field: 'quantity' } } }, { status }))
    const client = createApiClient({ baseUrl: '/api/v1', transport })
    await expect(client.request('/cart')).rejects.toMatchObject({ status, code: 'DOMAIN_ERROR', details: { field: 'quantity' } })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('normalizes an HTML proxy error without exposing its contents', async () => {
    const client = createApiClient({ baseUrl: '/api/v1', transport: async () => new Response('<html>private proxy details</html>', { status: 502 }) })
    await expect(client.request('/products')).rejects.toMatchObject({ status: 502, code: 'HTTP_ERROR', message: 'Не удалось выполнить запрос. Попробуйте еще раз.' })
  })

  it.each(['<html>SPA fallback</html>', ''])('rejects invalid successful JSON: %s', async (body) => {
    const client = createApiClient({ baseUrl: '/api/v1', transport: async () => new Response(body) })
    await expect(client.request('/products')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('accepts a response without content', async () => {
    const client = createApiClient({ baseUrl: '/api/v1', transport: async () => new Response(null, { status: 204 }) })
    await expect(client.request('/cart')).resolves.toBeUndefined()
  })

  it('normalizes network errors and does not retry a mutation', async () => {
    const transport = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'))
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => 'token' })
    await expect(client.request('/orders', { method: 'POST' })).rejects.toBeInstanceOf(ApiError)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('passes cancellation to the transport and preserves AbortError', async () => {
    const controller = new AbortController()
    const error = new DOMException('Cancelled', 'AbortError')
    const transport = vi.fn<typeof fetch>().mockRejectedValue(error)
    const client = createApiClient({ baseUrl: '/api/v1', transport })
    await expect(client.request('/products', { signal: controller.signal })).rejects.toBe(error)
    expect(transport.mock.calls[0]![1]?.signal).toBe(controller.signal)
  })

  it.each(['https://other.example/orders', '//other.example/orders', '/../orders'])('rejects paths outside the API: %s', async (path) => {
    const transport = vi.fn<typeof fetch>()
    const client = createApiClient({ baseUrl: '/api/v1', transport })
    await expect(client.request(path)).rejects.toThrow('API path')
    expect(transport).not.toHaveBeenCalled()
  })
})
