import { describe, expect, it, vi } from 'vitest'
import { createApiClient } from './client'
import { ApiError } from './errors'

describe('API client', () => {
  it('uses the configured CSRF cookie name without reading another environment token', async () => {
    document.cookie = 'csrf_token=unrelated-token; Path=/'
    document.cookie = 'review_csrf=signed-review-token; Path=/'
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
    const client = createApiClient({ baseUrl: '/api/v1', csrfCookieName: 'review_csrf', transport })
    await client.request('/auth/logout', { method: 'POST' })
    expect(new Headers(transport.mock.calls[0]![1]?.headers).get('X-CSRF-Token')).toBe(
      'signed-review-token',
    )
    document.cookie = 'review_csrf=; Max-Age=0; Path=/'
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
  })
  it('uses the configured URL, query parameters and session cookies', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [] }))
    const client = createApiClient({ baseUrl: '/api/v1/', transport })
    await expect(
      client.request('/products', { query: new URLSearchParams({ q: 'чай' }) }),
    ).resolves.toEqual({ items: [] })
    const [url, init] = transport.mock.calls[0]!
    expect(new URL(String(url)).pathname).toBe('/api/v1/products')
    expect(new URL(String(url)).searchParams.get('q')).toBe('чай')
    expect(init?.credentials).toBe('include')
    expect(init?.redirect).toBe('error')
  })

  it('reads the current CSRF token for every mutation', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(null, { status: 204 }))
    let token = 'first-token'
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => token })
    await client.request('/cart/items', { method: 'POST', body: { sku_id: 1, quantity: 2 } })
    token = 'rotated-token'
    await client.request('/cart', { method: 'DELETE' })
    expect(new Headers(transport.mock.calls[0]![1]?.headers).get('X-CSRF-Token')).toBe(
      'first-token',
    )
    expect(new Headers(transport.mock.calls[1]![1]?.headers).get('X-CSRF-Token')).toBe(
      'rotated-token',
    )
    expect(transport.mock.calls[0]![1]?.body).toBe('{"sku_id":1,"quantity":2}')
  })

  it('sends FormData without overriding the multipart content type', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ uploaded: true }))
    const client = createApiClient({
      baseUrl: '/api/v1',
      transport,
      getCsrfToken: () => 'csrf-token',
    })
    const body = new FormData()
    body.append('files', new File(['image'], 'product.webp', { type: 'image/webp' }))

    await expect(
      client.request('/staff/products/1/images', { method: 'POST', body }),
    ).resolves.toEqual({ uploaded: true })
    const init = transport.mock.calls[0]![1]
    expect(init?.body).toBe(body)
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false)
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('csrf-token')
  })

  it('prepares a guest session before the first mutation and reuses its CSRF token', async () => {
    let token: string | undefined
    const transport = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/auth/csrf')) {
        expect(init?.method).toBe('GET')
        expect(init?.credentials).toBe('include')
        token = 'guest-csrf-token'
        return new Response(null, { status: 204 })
      }
      expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe(token)
      return new Response(null, { status: 204 })
    })
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => token })
    await client.request('/cart/items', { method: 'POST', body: { sku_id: 1, quantity: 2 } })
    await client.request('/cart', { method: 'DELETE' })
    expect(transport.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/api/v1/auth/csrf',
      '/api/v1/cart/items',
      '/api/v1/cart',
    ])
  })

  it('shares one session request between concurrent first mutations', async () => {
    let token: string | undefined
    let finishSession: (() => void) | undefined
    const transport = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/auth/csrf')) {
        return new Promise<Response>((resolve) => {
          finishSession = () => {
            token = 'shared-csrf-token'
            resolve(new Response(null, { status: 204 }))
          }
        })
      }
      return new Response(null, { status: 204 })
    })
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => token })
    const add = client.request('/cart/items', { method: 'POST', body: { sku_id: 1, quantity: 1 } })
    const clear = client.request('/cart', { method: 'DELETE' })
    await vi.waitFor(() => expect(finishSession).toBeDefined())
    expect(transport).toHaveBeenCalledTimes(1)
    finishSession?.()
    await Promise.all([add, clear])
    expect(
      transport.mock.calls.filter(([input]) =>
        new URL(input.toString()).pathname.endsWith('/auth/csrf'),
      ),
    ).toHaveLength(1)
  })

  it('does not send a mutation when session setup returns no CSRF token', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => undefined })
    await expect(client.request('/orders', { method: 'POST' })).rejects.toMatchObject({
      code: 'CSRF_REQUIRED',
    })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(new URL(transport.mock.calls[0]![0].toString()).pathname).toBe('/api/v1/auth/csrf')
  })

  it('allows session setup to be retried after an error', async () => {
    let token: string | undefined
    let attempts = 0
    const transport = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/auth/csrf')) {
        attempts += 1
        if (attempts === 1)
          return Response.json(
            { error: { code: 'UNAVAILABLE', message: 'Попробуйте ещё раз.' } },
            { status: 503 },
          )
        token = 'retry-csrf-token'
      }
      return new Response(null, { status: 204 })
    })
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => token })
    await expect(client.request('/cart/items', { method: 'POST' })).rejects.toMatchObject({
      status: 503,
    })
    await expect(client.request('/cart/items', { method: 'POST' })).resolves.toBeUndefined()
    expect(attempts).toBe(2)
  })

  it('does not prepare a session for an already cancelled mutation', async () => {
    const controller = new AbortController()
    controller.abort()
    const transport = vi.fn<typeof fetch>()
    const client = createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => undefined })
    await expect(
      client.request('/cart/items', { method: 'POST', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport).not.toHaveBeenCalled()
  })

  it.each([401, 403, 409, 422])('preserves a domain error with status %i', async (status) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'DOMAIN_ERROR',
            message: 'Ошибка запроса',
            details: { field: 'quantity' },
          },
        },
        { status },
      ),
    )
    const client = createApiClient({ baseUrl: '/api/v1', transport })
    await expect(client.request('/cart')).rejects.toMatchObject({
      status,
      code: 'DOMAIN_ERROR',
      details: { field: 'quantity' },
    })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('normalizes an HTML proxy error without exposing its contents', async () => {
    const client = createApiClient({
      baseUrl: '/api/v1',
      transport: async () => new Response('<html>private proxy details</html>', { status: 502 }),
    })
    await expect(client.request('/products')).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_ERROR',
      message: 'Не удалось выполнить запрос. Попробуйте еще раз.',
    })
  })

  it.each(['<html>SPA fallback</html>', ''])(
    'rejects invalid successful JSON: %s',
    async (body) => {
      const client = createApiClient({
        baseUrl: '/api/v1',
        transport: async () => new Response(body),
      })
      await expect(client.request('/products')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    },
  )

  it('accepts a response without content', async () => {
    const client = createApiClient({
      baseUrl: '/api/v1',
      transport: async () => new Response(null, { status: 204 }),
    })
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

  it.each(['https://other.example/orders', '//other.example/orders', '/../orders'])(
    'rejects paths outside the API: %s',
    async (path) => {
      const transport = vi.fn<typeof fetch>()
      const client = createApiClient({ baseUrl: '/api/v1', transport })
      await expect(client.request(path)).rejects.toThrow('API path')
      expect(transport).not.toHaveBeenCalled()
    },
  )
})
