import { expect, it, vi } from 'vitest'
import { createApiClient } from './client'
import { withApiContract } from './contract'

it('resolves named path parameters and preserves the session and decimal strings', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ total: '125.50' }))
  const client = withApiContract(
    createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => 'csrf' }),
  )
  const response = await client.request('/cart/items/{sku_id}', {
    method: 'PATCH',
    params: { sku_id: 41 },
    body: { quantity: 2 },
  })
  expect(response.total).toBe('125.50')
  const [url, options] = transport.mock.calls[0]!
  expect(new URL(String(url)).pathname).toBe('/api/v1/cart/items/41')
  expect(options?.body).toBe('{"quantity":2}')
  expect(options?.credentials).toBe('include')
})

it('rejects traversal in a path parameter before sending a request', async () => {
  const transport = vi.fn<typeof fetch>()
  const client = withApiContract(createApiClient({ baseUrl: '/api/v1', transport }))
  await expect(
    client.request('/products/{slug}', { params: { slug: '../auth/me' } }),
  ).rejects.toThrow('API path parameter')
  expect(transport).not.toHaveBeenCalled()
})

it('handles a generated operation with an empty successful response', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
  const client = withApiContract(
    createApiClient({ baseUrl: '/api/v1', transport, getCsrfToken: () => 'csrf' }),
  )
  await expect(client.request('/auth/logout', { method: 'POST' })).resolves.toBeUndefined()
})
