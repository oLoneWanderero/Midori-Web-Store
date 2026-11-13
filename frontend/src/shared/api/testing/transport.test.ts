import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFixtureTransport } from './transport'
import { parseProductDetail } from '../../../entities/product/detail'
import { parseProductPage } from '../../../entities/product/catalog'

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown>>
}

describe('catalog fixture transport', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
  })

  it('keeps categories and filters available in the error scenario', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport('error')
    const filtersRequest = transport(new URL('http://localhost/api/v1/products/filters'))
    const productsRequest = transport(
      new URL('http://localhost/api/v1/products?page=1&page_size=12'),
    )
    await vi.runAllTimersAsync()
    const filters = await filtersRequest
    const products = await productsRequest
    expect(filters.status).toBe(200)
    expect(await json(filters)).toMatchObject({
      brands: expect.any(Array),
      countries: expect.any(Array),
    })
    expect(products.status).toBe(503)
  })

  it('returns an empty page and a missing detail in the empty scenario', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport('empty')
    const productsRequest = transport(
      new URL('http://localhost/api/v1/products?page=1&page_size=12'),
    )
    const detailRequest = transport(new URL('http://localhost/api/v1/products/vitamin-c-aki-16'))
    await vi.runAllTimersAsync()
    const products = await productsRequest
    const detail = await detailRequest
    expect(await json(products)).toMatchObject({ items: [], total: 0, page: 1, page_size: 12 })
    expect(detail.status).toBe(404)
  })

  it('returns current public ratings in catalog and detail, including textless scores', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    const rating = async (id: number, average: number | null, count: number) => {
      const response = await settle(transport(new URL(`http://localhost/api/v1/products/${id}`)))
      expect(response.status).toBe(200)
      expect(parseProductDetail(await response.json())).toMatchObject({
        rating_average: average,
        rating_count: count,
      })
      const page = await settle(transport(new URL('http://localhost/api/v1/products?page_size=48')))
      expect(
        parseProductPage(await page.json(), 1, 48).items.find((item) => item.id === id),
      ).toMatchObject({ rating_average: average, rating_count: count })
    }
    await rating(1, 5, 12)
    await rating(2, null, 0)
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const created = await settle(
      transport(new URL('http://localhost/api/v1/products/1/reviews'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' },
        body: JSON.stringify({ rating: 1 }),
      }),
    )
    expect(created.status).toBe(201)
    await rating(1, 4.7, 13)
    const roundedMinimum = await settle(
      transport(new URL('http://localhost/api/v1/products?rating_min=4.7')),
    )
    expect(await roundedMinimum.json()).toMatchObject({ total: 0, items: [] })
    const lowerMinimum = await settle(
      transport(new URL('http://localhost/api/v1/products?rating_min=4.6&sort=rating_desc')),
    )
    expect(await lowerMinimum.json()).toMatchObject({
      total: 1,
      items: [{ id: 1, rating_average: 4.7 }],
    })
    const reviews = await settle(
      transport(new URL('http://localhost/api/v1/products/1/reviews?page_size=1')),
    )
    expect(await reviews.json()).toMatchObject({ total: 13, items: [expect.any(Object)] })
  })

  it('aborts a slow request without waiting for its timer', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport('slow')
    const controller = new AbortController()
    const request = transport(new URL('http://localhost/api/v1/products?page=1&page_size=12'), {
      signal: controller.signal,
    })
    controller.abort()
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects unsupported methods and endpoints without forwarding them', async () => {
    const transport = createFixtureTransport()
    expect((await transport(new URL('http://localhost/api/v1/unknown'))).status).toBe(501)
    expect((await transport(new URL('http://localhost/api/v1/orders'))).status).toBe(405)
    expect(
      (await transport(new URL('http://localhost/api/v1/products'), { method: 'POST' })).status,
    ).toBe(405)
  })

  it('keeps cart state across protected cart requests', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    const added = await settle(
      transport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 2 }),
      }),
    )
    expect(await json(added)).toMatchObject({
      total_quantity: 2,
      total: '510.00',
      currency: 'RUB',
      items: [
        { sku_id: 21, quantity: 2, unit_price: '255.00', line_total: '510.00', available: true },
      ],
    })
    const updated = await settle(
      transport(new URL('http://localhost/api/v1/cart/items/21'), {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ quantity: 3 }),
      }),
    )
    expect(await json(updated)).toMatchObject({
      total_quantity: 3,
      total: '765.00',
      items: [{ quantity: 3, line_total: '765.00' }],
    })
    const cleared = await settle(
      transport(new URL('http://localhost/api/v1/cart'), { method: 'DELETE', headers }),
    )
    expect(await json(cleared)).toEqual({
      items: [],
      total_quantity: 0,
      total: '0.00',
      currency: 'RUB',
    })
  })

  it('previews the authoritative cart only with a valid CSRF token', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      transport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 2 }),
      }),
    )

    const denied = await settle(
      transport(new URL('http://localhost/api/v1/checkout/preview'), {
        method: 'POST',
        headers: { 'X-CSRF-Token': 'invalid' },
      }),
    )
    expect(denied.status).toBe(403)
    const preview = await settle(
      transport(new URL('http://localhost/api/v1/checkout/preview'), { method: 'POST', headers }),
    )
    expect(await json(preview)).toMatchObject({
      total_quantity: 2,
      total: '510.00',
      items: [{ sku_id: 21, quantity: 2, unit_price: '255.00', available: true }],
    })
  })

  it('returns the same order for an identical request key and rejects a changed body', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      transport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 2 }),
      }),
    )
    const body = {
      client_request_id: '10000000-0000-4000-8000-000000000001',
      customer_name: 'Анна Соколова',
      phone: '+7 914 123-45-67',
      email: null,
      comment: null,
      payment_method: 'PAY_ON_PICKUP',
      items: [{ sku_id: 21, quantity: 2 }],
    }
    const first = await settle(
      transport(new URL('http://localhost/api/v1/orders'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    )
    expect(first.status).toBe(201)
    const created = (await json(first)) as { public_id: string }
    const publicOrder = await settle(
      transport(new URL(`http://localhost/api/v1/orders/public/${created.public_id}`)),
    )
    expect(await json(publicOrder)).toMatchObject({
      public_id: created.public_id,
      status: 'NEW',
      total_quantity: 2,
      total: '510.00',
      items: [
        { name: 'Гель для умывания Mori', quantity: 2, unit_price: '255.00', line_total: '510.00' },
      ],
    })
    const repeated = await settle(
      transport(new URL('http://localhost/api/v1/orders'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    )
    expect(await json(repeated)).toEqual(created)
    const cart = await settle(transport(new URL('http://localhost/api/v1/cart')))
    expect(await json(cart)).toMatchObject({ items: [], total_quantity: 0, total: '0.00' })
    const conflict = await settle(
      transport(new URL('http://localhost/api/v1/orders'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, comment: 'Другой комментарий' }),
      }),
    )
    expect(conflict.status).toBe(409)
    expect(await json(conflict)).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } })
  })

  it('validates order contacts and the current cart before creation', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      transport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 2 }),
      }),
    )
    const body = {
      client_request_id: '10000000-0000-4000-8000-000000000001',
      customer_name: 'Анна Соколова',
      phone: '+7 914 123-45-67',
      email: null,
      comment: null,
      payment_method: 'PAY_ON_PICKUP',
      items: [{ sku_id: 21, quantity: 2 }],
    }
    const invalid = await settle(
      transport(new URL('http://localhost/api/v1/orders'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, phone: '12' }),
      }),
    )
    expect(invalid.status).toBe(422)
    expect(await json(invalid)).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { fields: { phone: 'INVALID' } } },
    })

    const changed = await settle(
      transport(new URL('http://localhost/api/v1/orders'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...body,
          client_request_id: '20000000-0000-4000-8000-000000000002',
          items: [{ sku_id: 21, quantity: 1 }],
        }),
      }),
    )
    expect(changed.status).toBe(409)
    expect(await json(changed)).toMatchObject({ error: { code: 'CART_CHANGED' } })
  })

  it('returns a conflict without changing the last accepted quantity', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      transport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 5 }),
      }),
    )
    const conflict = await settle(
      transport(new URL('http://localhost/api/v1/cart/items/21'), {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ quantity: 6 }),
      }),
    )
    expect(conflict.status).toBe(409)
    expect(await json(conflict)).toMatchObject({ error: { code: 'QUANTITY_CONFLICT' } })
    const current = await settle(transport(new URL('http://localhost/api/v1/cart')))
    expect(await json(current)).toMatchObject({
      total_quantity: 5,
      total: '1275.00',
      items: [{ quantity: 5 }],
    })
  })

  it('restores the fixture cart when the application transport is recreated', async () => {
    vi.useFakeTimers()
    const storedValues = new Map<string, string>()
    const storage = {
      getItem: vi.fn((key: string) => storedValues.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        storedValues.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        storedValues.delete(key)
      }),
    }
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    const firstTransport = createFixtureTransport('success', storage)
    await settle(firstTransport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      firstTransport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 2 }),
      }),
    )

    const reloadedTransport = createFixtureTransport('success', storage)
    const restored = await settle(reloadedTransport(new URL('http://localhost/api/v1/cart')))
    expect(await json(restored)).toMatchObject({
      total_quantity: 2,
      total: '510.00',
      items: [{ sku_id: 21, quantity: 2 }],
    })
  })

  it('restores a public order when the fixture transport is recreated', async () => {
    vi.useFakeTimers()
    const storedValues = new Map<string, string>()
    const storage = {
      getItem: vi.fn((key: string) => storedValues.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        storedValues.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        storedValues.delete(key)
      }),
    }
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    const firstTransport = createFixtureTransport('success', storage)
    await settle(firstTransport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      firstTransport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 1 }),
      }),
    )
    const created = (await json(
      await settle(
        firstTransport(new URL('http://localhost/api/v1/orders'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            client_request_id: '10000000-0000-4000-8000-000000000001',
            customer_name: 'Анна Соколова',
            phone: '+7 914 123-45-67',
            email: null,
            comment: null,
            payment_method: 'PAY_ON_PICKUP',
            items: [{ sku_id: 21, quantity: 1 }],
          }),
        }),
      ),
    )) as { public_id: string }

    const reloadedTransport = createFixtureTransport('success', storage)
    const restored = await settle(
      reloadedTransport(new URL(`http://localhost/api/v1/orders/public/${created.public_id}`)),
    )
    expect(restored.status).toBe(200)
    expect(await json(restored)).toMatchObject({
      public_id: created.public_id,
      status: 'NEW',
      total: '255.00',
    })
    expect(JSON.stringify([...storedValues.values()])).not.toContain('Анна Соколова')
    expect(JSON.stringify([...storedValues.values()])).not.toContain('+7 914 123-45-67')
  })

  it('removes private request data from the previous fixture order format', async () => {
    vi.useFakeTimers()
    const publicId = '30000000-0000-4000-8000-000000000001'
    const publicOrder = {
      public_id: publicId,
      status: 'NEW',
      created_at: '2026-09-28T02:15:00Z',
      reserved_until: '2026-09-29T02:15:00Z',
      items: [
        { name: 'Гель для умывания Mori', quantity: 1, unit_price: '255.00', line_total: '255.00' },
      ],
      total_quantity: 1,
      total: '255.00',
      currency: 'RUB',
    }
    const storedValues = new Map([
      [
        'midori:fixture-orders:v1',
        JSON.stringify([
          [
            'request-id',
            { canonicalBody: '{"phone":"+7 914 123-45-67"}', publicId, order: publicOrder },
          ],
        ]),
      ],
    ])
    const storage = {
      getItem: vi.fn((key: string) => storedValues.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        storedValues.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        storedValues.delete(key)
      }),
    }
    const transport = createFixtureTransport('success', storage)
    const request = transport(new URL(`http://localhost/api/v1/orders/public/${publicId}`))
    await vi.runAllTimersAsync()
    expect(await json(await request)).toMatchObject(publicOrder)
    expect(storedValues.get('midori:fixture-orders:v1')).not.toContain('phone')
    expect(storedValues.get('midori:fixture-orders:v1')).not.toContain('canonicalBody')
  })

  it('updates and restores profile contacts only for an authenticated session', async () => {
    vi.useFakeTimers()
    const storedValues = new Map<string, string>()
    const storage = {
      getItem: vi.fn((key: string) => storedValues.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        storedValues.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        storedValues.delete(key)
      }),
    }
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    const transport = createFixtureTransport('success', storage)
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const updated = await settle(
      transport(new URL('http://localhost/api/v1/me'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' },
        body: JSON.stringify({ name: 'Анна Новая', email: 'anna.new@example.com' }),
      }),
    )
    expect(await json(updated)).toMatchObject({
      name: 'Анна Новая',
      email: 'anna.new@example.com',
      role: 'CUSTOMER',
    })

    const restored = createFixtureTransport('success', storage)
    expect(
      await json(await settle(restored(new URL('http://localhost/api/v1/auth/me')))),
    ).toMatchObject({ name: 'Анна Новая', email: 'anna.new@example.com' })
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    expect(
      (await settle(restored(new URL('http://localhost/api/v1/me/orders?page=1&page_size=10'))))
        .status,
    ).toBe(401)
  })

  it('lists owned orders and adds an authenticated order to private history', async () => {
    vi.useFakeTimers()
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    const initial = (await json(
      await settle(transport(new URL('http://localhost/api/v1/me/orders?page=1&page_size=10'))),
    )) as { items: { id: number }[]; total: number }
    expect(initial.total).toBe(2)
    expect(
      await json(
        await settle(
          transport(new URL(`http://localhost/api/v1/me/orders/${initial.items[0]!.id}`)),
        ),
      ),
    ).toMatchObject({ customer_name: 'Анна Соколова', phone: '+7 (914) 123-45-67' })

    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    await settle(
      transport(new URL('http://localhost/api/v1/cart/items'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku_id: 21, quantity: 1 }),
      }),
    )
    const created = await settle(
      transport(new URL('http://localhost/api/v1/orders'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          client_request_id: '10000000-0000-4000-8000-000000000001',
          customer_name: 'Анна Новая',
          phone: '+7 999 000-00-00',
          email: 'anna@example.com',
          comment: null,
          payment_method: 'PAY_ON_PICKUP',
          items: [{ sku_id: 21, quantity: 1 }],
        }),
      }),
    )
    expect(created.status).toBe(201)
    const createdOrder = (await json(created)) as { public_id: string }
    const next = (await json(
      await settle(transport(new URL('http://localhost/api/v1/me/orders?page=1&page_size=10'))),
    )) as { items: { id: number }[]; total: number }
    expect(next.total).toBe(3)
    expect(
      await json(
        await settle(transport(new URL(`http://localhost/api/v1/me/orders/${next.items[0]!.id}`))),
      ),
    ).toMatchObject({ customer_name: 'Анна Новая', phone: '+7 999 000-00-00', total: '255.00' })
    const cancelled = await settle(
      transport(new URL(`http://localhost/api/v1/me/orders/${next.items[0]!.id}/cancel`), {
        method: 'POST',
        headers,
      }),
    )
    expect(await json(cancelled)).toMatchObject({ status: 'CANCELLED', reserved_until: null })
    expect(
      await json(
        await settle(
          transport(new URL(`http://localhost/api/v1/orders/public/${createdOrder.public_id}`)),
        ),
      ),
    ).toMatchObject({ status: 'CANCELLED', reserved_until: null })
  })

  it('cancels only eligible owned orders and persists the confirmed status', async () => {
    vi.useFakeTimers()
    const storedValues = new Map<string, string>()
    const storage = {
      getItem: vi.fn((key: string) => storedValues.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        storedValues.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        storedValues.delete(key)
      }),
    }
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    const transport = createFixtureTransport('success', storage)
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'X-CSRF-Token': 'fixture-csrf-token' }

    const cancelled = await settle(
      transport(new URL('http://localhost/api/v1/me/orders/102/cancel'), {
        method: 'POST',
        headers,
      }),
    )
    expect(await json(cancelled)).toMatchObject({
      id: 102,
      status: 'CANCELLED',
      reserved_until: null,
    })
    const history = (await json(
      await settle(transport(new URL('http://localhost/api/v1/me/orders?page=1&page_size=10'))),
    )) as { items: { id: number; status: string }[] }
    expect(history.items.find((order) => order.id === 102)?.status).toBe('CANCELLED')

    const repeated = await settle(
      transport(new URL('http://localhost/api/v1/me/orders/102/cancel'), {
        method: 'POST',
        headers,
      }),
    )
    expect(repeated.status).toBe(409)
    expect(await json(repeated)).toMatchObject({
      error: { code: 'ORDER_STATE_CONFLICT', details: { current_status: 'CANCELLED' } },
    })
    expect(
      (
        await settle(
          transport(new URL('http://localhost/api/v1/me/orders/101/cancel'), {
            method: 'POST',
            headers,
          }),
        )
      ).status,
    ).toBe(409)

    const restored = createFixtureTransport('success', storage)
    expect(
      await json(await settle(restored(new URL('http://localhost/api/v1/me/orders/102')))),
    ).toMatchObject({ status: 'CANCELLED', reserved_until: null })
  })

  it('restores and ends a session while rotating CSRF after each session change', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const initialCsrf = 'fixture-csrf-token'
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': initialCsrf }
    const loggedIn = await settle(
      transport(new URL('http://localhost/api/v1/auth/login'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ email: 'customer@example.com', password: 'Midori123' }),
      }),
    )
    expect(loggedIn.status).toBe(200)
    expect(await json(loggedIn)).toMatchObject({
      cart: { items: [], total_quantity: 0 },
      cart_merge: { guest_item_count: 0 },
    })
    expect(document.cookie).toContain('fixture_session=customer')
    expect(document.cookie).toContain('csrf_token=fixture-csrf-token-rotated')

    const restoredTransport = createFixtureTransport()
    const currentUser = await settle(restoredTransport(new URL('http://localhost/api/v1/auth/me')))
    expect(await json(currentUser)).toMatchObject({ name: 'Анна Соколова', role: 'CUSTOMER' })

    const staleCsrf = await settle(
      restoredTransport(new URL('http://localhost/api/v1/auth/logout'), {
        method: 'POST',
        headers,
      }),
    )
    expect(staleCsrf.status).toBe(403)
    const rotatedHeaders = { 'X-CSRF-Token': 'fixture-csrf-token-rotated' }
    const loggedOut = await settle(
      restoredTransport(new URL('http://localhost/api/v1/auth/logout-all'), {
        method: 'POST',
        headers: rotatedHeaders,
      }),
    )
    expect(loggedOut.status).toBe(204)
    expect(document.cookie).not.toContain('fixture_session=customer')
    expect(document.cookie).toContain('csrf_token=fixture-csrf-token-rotated-rotated')
    expect(
      (await settle(restoredTransport(new URL('http://localhost/api/v1/auth/me')))).status,
    ).toBe(401)
  })

  it('merges the guest cart into the account and starts a fresh guest cart after logout', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const request = (path: string, token: string, body?: unknown) =>
      transport(new URL(`http://localhost/api/v1${path}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })

    await settle(request('/cart/items', 'fixture-csrf-token', { sku_id: 21, quantity: 2 }))
    const firstLogin = await settle(
      request('/auth/login', 'fixture-csrf-token', {
        email: 'customer@example.com',
        password: 'Midori123',
      }),
    )
    expect(await json(firstLogin)).toMatchObject({
      cart: { total_quantity: 2, items: [{ sku_id: 21, quantity: 2 }] },
      cart_merge: {
        guest_item_count: 1,
        merged_item_count: 1,
        adjusted_item_count: 0,
        removed_item_count: 0,
      },
    })

    await settle(request('/cart/items', 'fixture-csrf-token-rotated', { sku_id: 21, quantity: 2 }))
    await settle(request('/auth/logout', 'fixture-csrf-token-rotated'))
    expect(
      await json(await settle(transport(new URL('http://localhost/api/v1/cart')))),
    ).toMatchObject({ total_quantity: 0 })

    await settle(
      request('/cart/items', 'fixture-csrf-token-rotated-rotated', { sku_id: 21, quantity: 2 }),
    )
    const secondLogin = await settle(
      request('/auth/login', 'fixture-csrf-token-rotated-rotated', {
        email: 'customer@example.com',
        password: 'Midori123',
      }),
    )
    expect(await json(secondLogin)).toMatchObject({
      cart: { total_quantity: 5, items: [{ sku_id: 21, quantity: 5 }] },
      cart_merge: {
        guest_item_count: 1,
        merged_item_count: 0,
        adjusted_item_count: 1,
        removed_item_count: 0,
      },
    })
  })

  it('validates protected login and registration requests', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    const denied = await settle(
      transport(new URL('http://localhost/api/v1/auth/login'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ email: 'customer@example.com', password: 'incorrect' }),
      }),
    )
    expect(await json(denied)).toMatchObject({ error: { code: 'INVALID_CREDENTIALS' } })
    const duplicate = await settle(
      transport(new URL('http://localhost/api/v1/auth/register'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Анна',
          email: 'customer@example.com',
          password: 'password1',
          documents_accepted: true,
        }),
      }),
    )
    expect(await json(duplicate)).toMatchObject({
      error: {
        code: 'EMAIL_ALREADY_REGISTERED',
        details: { fields: { email: 'ALREADY_REGISTERED' } },
      },
    })
    const created = await settle(
      transport(new URL('http://localhost/api/v1/auth/register'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Анна',
          email: 'anna@example.com',
          password: 'password1',
          documents_accepted: true,
        }),
      }),
    )
    expect(created.status).toBe(201)
  })

  it('allows staff and admin sessions to read a filtered paginated order queue', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }

    const anonymous = await settle(
      transport(new URL('http://localhost/api/v1/staff/orders?page=1&page_size=10')),
    )
    expect(anonymous.status).toBe(401)

    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const customer = await settle(
      transport(new URL('http://localhost/api/v1/staff/orders?page=1&page_size=10')),
    )
    expect(customer.status).toBe(403)

    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const first = (await json(
      await settle(transport(new URL('http://localhost/api/v1/staff/orders?page=1&page_size=10'))),
    )) as { items: { id: number; customer_name?: string; history?: unknown[] }[]; total: number }
    expect(first.total).toBe(13)
    expect(first.items).toHaveLength(10)
    expect(first.items[0]?.id).toBe(220)
    expect(first.items[0]).not.toHaveProperty('customer_name')
    expect(first.items[0]).not.toHaveProperty('history')

    const ready = (await json(
      await settle(
        transport(new URL('http://localhost/api/v1/staff/orders?page=1&page_size=10&status=READY')),
      ),
    )) as { items: { status: string }[]; total: number }
    expect(ready.total).toBe(3)
    expect(ready.items.every((order) => order.status === 'READY')).toBe(true)

    document.cookie = 'fixture_session=admin; Path=/; SameSite=Lax'
    const second = (await json(
      await settle(transport(new URL('http://localhost/api/v1/staff/orders?page=2&page_size=10'))),
    )) as { items: unknown[]; page: number }
    expect(second).toMatchObject({ page: 2 })
    expect(second.items).toHaveLength(3)
  })

  it('returns staff order details and protects them from customer sessions', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }

    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    expect(
      (await settle(transport(new URL('http://localhost/api/v1/staff/orders/218')))).status,
    ).toBe(403)

    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const response = await settle(transport(new URL('http://localhost/api/v1/staff/orders/218')))
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({
      id: 218,
      status: 'READY',
      customer_name: 'Максим Орлов',
      phone: '+7 (914) 123-45-67',
      items: [{ sku_id: 1218, article: 'MID-218', quantity: 3 }],
      history: [
        { status: 'NEW', actor_type: 'CUSTOMER' },
        { status: 'ASSEMBLING', actor_type: 'STAFF' },
        { status: 'READY', actor_type: 'STAFF' },
      ],
    })
    expect(
      (await settle(transport(new URL('http://localhost/api/v1/staff/orders/999')))).status,
    ).toBe(404)
    expect(
      (
        await settle(
          transport(new URL('http://localhost/api/v1/staff/orders/218'), { method: 'POST' }),
        )
      ).status,
    ).toBe(405)
  })

  it('runs explicit staff order commands and enforces their transitions', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const headers = { 'X-CSRF-Token': 'fixture-csrf-token' }
    const command = (id: number, name: string, options: RequestInit = {}) =>
      transport(new URL(`http://localhost/api/v1/staff/orders/${id}/${name}`), {
        method: 'POST',
        headers,
        ...options,
      })

    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    expect((await settle(command(220, 'start-assembling'))).status).toBe(403)

    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const assembling = await settle(command(220, 'start-assembling'))
    expect(await json(assembling)).toMatchObject({
      id: 220,
      status: 'ASSEMBLING',
      history: [
        { status: 'NEW' },
        { status: 'ASSEMBLING', actor_type: 'STAFF', actor_name: 'Ирина Морозова' },
      ],
    })

    const ready = (await json(await settle(command(220, 'mark-ready')))) as {
      reserved_until: string
      history: unknown[]
      status: string
    }
    expect(ready.status).toBe('READY')
    expect(ready.reserved_until).toEqual(expect.any(String))
    expect(ready.history).toHaveLength(3)

    const completed = (await json(await settle(command(220, 'complete')))) as {
      reserved_until: null
      history: unknown[]
      status: string
    }
    expect(completed).toMatchObject({ status: 'COMPLETED', reserved_until: null })
    expect(completed.history).toHaveLength(4)

    const repeated = await settle(command(220, 'complete'))
    expect(repeated.status).toBe(409)
    expect(await json(repeated)).toMatchObject({
      error: { code: 'ORDER_STATE_CONFLICT', details: { current_status: 'COMPLETED' } },
    })

    const cancelled = (await json(await settle(command(217, 'cancel')))) as {
      reserved_until: null
      status: string
    }
    expect(cancelled).toMatchObject({ status: 'CANCELLED', reserved_until: null })
    expect(
      (await settle(transport(new URL('http://localhost/api/v1/staff/orders/217')))).status,
    ).toBe(200)
    expect(
      (await settle(command(216, 'complete', { headers: { 'X-CSRF-Token': 'invalid' } }))).status,
    ).toBe(403)
  })

  it('expires a staff order before applying a late command', async () => {
    vi.useFakeTimers()
    const activeAt = Date.now()
    const transport = createFixtureTransport()
    vi.setSystemTime(activeAt + 14 * 24 * 60 * 60 * 1000)
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const headers = { 'X-CSRF-Token': 'fixture-csrf-token' }

    const command = await settle(
      transport(new URL('http://localhost/api/v1/staff/orders/220/start-assembling'), {
        method: 'POST',
        headers,
      }),
    )
    expect(command.status).toBe(409)
    expect(await json(command)).toMatchObject({
      error: { code: 'ORDER_STATE_CONFLICT', details: { current_status: 'EXPIRED' } },
    })

    const current = (await json(
      await settle(transport(new URL('http://localhost/api/v1/staff/orders/220'))),
    )) as {
      status: string
      reserved_until: string | null
      history: { status: string; actor_type: string; actor_name: string | null }[]
    }
    expect(current).toMatchObject({ status: 'EXPIRED', reserved_until: null })
    expect(current.history.at(-1)).toEqual(
      expect.objectContaining({ status: 'EXPIRED', actor_type: 'SYSTEM', actor_name: null }),
    )
  })

  it('creates and publishes one-SKU products into the public catalog', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    const createdResponse = await settle(
      transport(new URL('http://localhost/api/v1/staff/products'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Маска Hikari',
          description: 'Тканевая маска.',
          category_id: 2,
          brand_id: 1,
          country_of_origin: 'JP',
          manufacturer: 'Hikari Labs',
          ingredients: 'Ткань и сыворотка.',
          sku: {
            barcode: null,
            net_quantity: '1',
            net_unit: 'PCS',
            price: '390.00',
          },
        }),
      }),
    )
    expect(createdResponse.status).toBe(201)
    const created = (await json(createdResponse)) as { id: number; status: string }
    expect(created).toMatchObject({ id: 31, status: 'DRAFT' })

    const files = new FormData()
    files.append('files', new File(['image'], 'hikari.webp', { type: 'image/webp' }))
    const upload = await settle(
      transport(new URL(`http://localhost/api/v1/staff/products/${created.id}/images`), {
        method: 'POST',
        headers: { 'X-CSRF-Token': 'fixture-csrf-token' },
        body: files,
      }),
    )
    expect(await json(upload)).toMatchObject({ images: [{ alt: 'hikari', is_primary: true }] })

    const publish = await settle(
      transport(new URL(`http://localhost/api/v1/staff/products/${created.id}/publish`), {
        method: 'POST',
        headers: { 'X-CSRF-Token': 'fixture-csrf-token' },
      }),
    )
    expect(await json(publish)).toMatchObject({ status: 'PUBLISHED' })
    const catalog = (await json(
      await settle(
        transport(new URL('http://localhost/api/v1/products?q=Маска+Hikari&page=1&page_size=12')),
      ),
    )) as { items: { name: string }[] }
    expect(catalog.items).toEqual([expect.objectContaining({ name: 'Маска Hikari' })])
  })

  it('records stock operations without consuming reserved units', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' }
    const operation = (name: string, body: unknown) =>
      settle(
        transport(new URL(`http://localhost/api/v1/staff/inventory/41/${name}`), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }),
      )

    expect(
      await json(await settle(transport(new URL('http://localhost/api/v1/staff/inventory/41')))),
    ).toMatchObject({ on_hand: 12, reserved: 2, available: 10 })
    const blockedWriteOff = await operation('write-off', { quantity: 11, reason: 'Повреждение' })
    expect(blockedWriteOff.status).toBe(409)
    expect(await json(blockedWriteOff)).toMatchObject({
      error: { code: 'INSUFFICIENT_AVAILABLE_STOCK', details: { available: 10, reserved: 2 } },
    })
    expect((await operation('adjust', { actual_on_hand: 1, reason: 'Пересчёт' })).status).toBe(409)

    expect(
      await json(await operation('receive', { quantity: 3, comment: 'Поставка №204' })),
    ).toMatchObject({ on_hand: 15, reserved: 2, available: 13 })
    expect(
      await json(await operation('write-off', { quantity: 4, reason: 'Повреждение упаковки' })),
    ).toMatchObject({ on_hand: 11, reserved: 2, available: 9 })
    expect(
      await json(await operation('adjust', { actual_on_hand: 13, reason: 'Инвентаризация' })),
    ).toMatchObject({ on_hand: 13, reserved: 2, available: 11 })
    const history = (await json(
      await settle(
        transport(
          new URL('http://localhost/api/v1/staff/inventory/41/movements?page=1&page_size=10'),
        ),
      ),
    )) as { items: { type: string; quantity: number }[] }
    expect(history.items.slice(0, 3)).toEqual([
      expect.objectContaining({ type: 'ADJUSTMENT', quantity: 2 }),
      expect.objectContaining({ type: 'WRITE_OFF', quantity: -4 }),
      expect.objectContaining({ type: 'RECEIPT', quantity: 3 }),
    ])
  })

  it('creates staff and admin fixture sessions through the normal login flow', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    const login = (email: string, token: string) =>
      transport(new URL('http://localhost/api/v1/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ email, password: 'Midori123' }),
      })

    expect((await settle(login('staff@example.com', 'fixture-csrf-token'))).status).toBe(200)
    expect(
      await json(await settle(transport(new URL('http://localhost/api/v1/auth/me')))),
    ).toMatchObject({ email: 'staff@example.com', role: 'STAFF' })
    expect((await settle(login('admin@example.com', 'fixture-csrf-token-rotated'))).status).toBe(
      200,
    )
    expect(
      await json(await settle(transport(new URL('http://localhost/api/v1/auth/me')))),
    ).toMatchObject({ email: 'admin@example.com', role: 'ADMIN' })
  })

  it('enforces admin access and ends access for a blocked staff account', async () => {
    vi.useFakeTimers()
    const transport = createFixtureTransport()
    const settle = async (request: Promise<Response>) => {
      await vi.runAllTimersAsync()
      return request
    }
    await settle(transport(new URL('http://localhost/api/v1/auth/csrf')))
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    expect(
      (await settle(transport(new URL('http://localhost/api/v1/admin/users?page=1&page_size=10'))))
        .status,
    ).toBe(403)

    document.cookie = 'fixture_session=admin; Path=/; SameSite=Lax'
    const blocked = await settle(
      transport(new URL('http://localhost/api/v1/admin/users/2/block'), {
        method: 'POST',
        headers: { 'X-CSRF-Token': 'fixture-csrf-token' },
      }),
    )
    expect(await json(blocked)).toMatchObject({ id: 2, role: 'STAFF', is_blocked: true })
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const current = await settle(transport(new URL('http://localhost/api/v1/auth/me')))
    expect(current.status).toBe(403)
    expect(await json(current)).toMatchObject({ error: { code: 'ACCOUNT_BLOCKED' } })
  })
})
