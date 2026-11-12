import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApiClient } from '../../shared/api/client'
import { createFixtureTransport } from '../../shared/api/testing/transport'
import { createReviewApi } from './api'

function setup(scenario: 'success' | 'empty' | 'error' | 'slow' = 'success', storage?: Storage) {
  const transport = vi.fn(createFixtureTransport(scenario, storage))
  const client = createApiClient({ baseUrl: '/api/v1', transport })
  const service = createReviewApi(client)
  return { service, transport, client }
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  const result = promise.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error: error as unknown }),
  )
  await vi.runAllTimersAsync()
  const outcome = await result
  if (!outcome.ok) throw outcome.error
  return outcome.value
}

describe('manual review API with the development transport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    sessionStorage.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
  })

  it('runs all nine operations, pagination, moderation, conflicts and final deletion', async () => {
    const { service, transport } = setup()
    expect((await settle(service.listProductReviews(1))).total).toBe(12)
    expect((await settle(service.listProductReviews(1, { page: 2 }))).items).toHaveLength(2)
    await expect(settle(service.getOwnReview(1))).rejects.toMatchObject({ status: 401 })
    document.cookie = 'fixture_session=customer; Path=/'
    expect(await settle(service.getOwnReview(1))).toBeNull()
    const created = await settle(service.createReview(1, { rating: 5, comment: '  Чай\r\n🍵  ' }))
    expect(created).toMatchObject({ product_id: 1, comment: 'Чай\n🍵', version: 1 })
    await expect(settle(service.createReview(1, { rating: 5 }))).rejects.toMatchObject({
      code: 'REVIEW_ALREADY_EXISTS',
    })
    const edited = await settle(service.updateReview(created.id, { rating: 4, version: 1 }))
    expect(edited).toMatchObject({ comment: null, version: 2 })
    await expect(
      settle(service.updateReview(created.id, { rating: 3, version: 1 })),
    ).rejects.toMatchObject({ code: 'REVIEW_VERSION_CONFLICT' })
    document.cookie = 'fixture_session=staff; Path=/'
    await expect(
      settle(service.hideReview(created.id, { version: 2, reason: 'Причина' })),
    ).rejects.toMatchObject({ status: 403 })
    await expect(settle(service.deleteReview(created.id, 2))).rejects.toMatchObject({ status: 404 })
    document.cookie = 'fixture_session=admin; Path=/'
    const hidden = await settle(service.hideReview(created.id, { version: 2, reason: 'Причина' }))
    expect(hidden).toMatchObject({ version: 3, is_hidden: true, hidden_by: 3 })
    expect(
      await settle(service.hideReview(created.id, { version: 3, reason: 'Причина' })),
    ).toMatchObject({ version: 3 })
    expect((await settle(service.getAdminReview(created.id))).id).toBe(created.id)
    expect((await settle(service.listAdminReviews({ productId: 1, isHidden: false }))).total).toBe(
      12,
    )
    expect((await settle(service.listAdminReviews({ productId: 1, isHidden: true }))).total).toBe(1)
    document.cookie = 'fixture_session=customer; Path=/'
    expect((await settle(service.getOwnReview(1)))?.hidden_reason).toBe('Причина')
    const own = await settle(
      service.updateReview(created.id, { version: 3, rating: 3, comment: '<b>текст</b>' }),
    )
    expect(own).toMatchObject({ version: 4, is_hidden: true })
    document.cookie = 'fixture_session=admin; Path=/'
    expect(await settle(service.restoreReview(created.id, { version: 4 }))).toMatchObject({
      version: 5,
      hidden_by: null,
    })
    document.cookie = 'fixture_session=customer; Path=/'
    await expect(settle(service.deleteReview(created.id, 5))).resolves.toBeUndefined()
    const deletion = transport.mock.calls.find(
      ([url, init]) =>
        String(url).includes(`/reviews/${created.id}?version=5`) && init?.method === 'DELETE',
    )!
    expect(deletion[1]?.body).toBeUndefined()
    expect(new Headers(deletion[1]?.headers).get('X-CSRF-Token')).toBeTruthy()
    expect(deletion[1]?.credentials).toBe('include')
    const replacement = await settle(service.createReview(1, { rating: 2 }))
    expect(replacement.id).not.toBe(created.id)
    await expect(settle(service.deleteReview(created.id, 5))).rejects.toMatchObject({
      code: 'REVIEW_NOT_FOUND',
    })
    expect((await settle(service.getOwnReview(1)))?.id).toBe(replacement.id)
  })

  it('persists own/hidden reviews across transport recreation and keeps archived own reviews readable', async () => {
    document.cookie = 'fixture_session=customer; Path=/'
    const { service } = setup('success', sessionStorage)
    expect((await settle(service.getOwnReview(2)))?.is_hidden).toBe(true)
    const created = await settle(service.createReview(1, { rating: 5 }))
    const reloaded = setup('success', sessionStorage)
    expect((await settle(reloaded.service.getOwnReview(1)))?.id).toBe(created.id)
    expect((await settle(reloaded.service.getOwnReview(2)))?.hidden_reason).toBeTruthy()
    await settle(
      reloaded.client.request('/me', {
        method: 'PATCH',
        body: { name: 'Новое имя', email: 'customer@example.com' },
      }),
    )
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    expect(
      (await settle(reloaded.service.listProductReviews(1))).items.find(
        (item) => item.id === created.id,
      )?.author_name,
    ).toBe('Новое имя')
    document.cookie = 'fixture_session=staff; Path=/'
    await settle(reloaded.client.request('/staff/products/1/archive', { method: 'POST' }))
    document.cookie = 'fixture_session=customer; Path=/'
    expect((await settle(reloaded.service.getOwnReview(1)))?.id).toBe(created.id)
    await expect(settle(reloaded.service.listProductReviews(1))).rejects.toMatchObject({
      code: 'PRODUCT_NOT_FOUND',
    })
  })

  it('supports empty/error scenarios and aborts slow reads', async () => {
    expect(await settle(setup('empty').service.listProductReviews(1))).toMatchObject({
      items: [],
      total: 0,
    })
    await expect(settle(setup('error').service.listProductReviews(1))).rejects.toMatchObject({
      status: 503,
    })
    const controller = new AbortController()
    const request = setup('slow').service.listProductReviews(1, {}, controller.signal)
    const assertion = expect(request).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await assertion
  })

  it('rejects wrong identities, malformed responses and unexpected DELETE bodies', async () => {
    const own = {
      id: 10,
      product_id: 9,
      rating: 5,
      comment: null,
      author_name: 'Анна',
      version: 1,
      is_hidden: false,
      hidden_reason: null,
      created_at: '2026-11-12T00:00:00Z',
      updated_at: '2026-11-12T00:00:00Z',
    }
    const request = vi.fn().mockResolvedValue(own)
    const service = createReviewApi({ request })
    await expect(service.createReview(7, { rating: 5 })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
    await expect(service.updateReview(11, { rating: 5, version: 1 })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
    await expect(service.deleteReview(10, 1)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    request.mockResolvedValue({ review: own })
    await expect(service.getOwnReview(7)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('validates IDs/versions before transport and serializes only allowed body fields', async () => {
    const request = vi.fn().mockResolvedValue(undefined)
    const service = createReviewApi({ request })
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(service.deleteReview(id, 1)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(service.deleteReview(1, id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    expect(request).not.toHaveBeenCalled()
    await expect(
      service.createReview(7, { rating: 5, comment: null, author_id: 9 } as Parameters<
        typeof service.createReview
      >[1]),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(request).toHaveBeenLastCalledWith('/products/7/reviews', {
      method: 'POST',
      body: { rating: 5, comment: null },
    })
  })

  it('reconciles a lost publication response by own GET without retrying POST', async () => {
    document.cookie = 'fixture_session=customer; Path=/'
    const server = createFixtureTransport()
    const transport = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const response = await server(url, init)
      if (String(url).endsWith('/products/1/reviews') && init?.method === 'POST')
        throw new TypeError('Response lost')
      return response
    })
    const service = createReviewApi(createApiClient({ baseUrl: '/api/v1', transport }))
    await expect(settle(service.createReview(1, { rating: 5 }))).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    })
    expect((await settle(service.getOwnReview(1)))?.rating).toBe(5)
    expect(transport.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })
})
