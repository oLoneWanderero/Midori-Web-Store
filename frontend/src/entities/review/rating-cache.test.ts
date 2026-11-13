import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { api, ApiError } from '../../shared/api'
import {
  fixtureProductDetail,
  fixtureProductPage,
  productFixtures,
} from '../../shared/api/testing/products'
import { categoryFixture } from '../../shared/api/testing/categories'
import { ownReviewFixture, adminReviewFixture } from '../../test/reviews'
import { productsQuery } from '../product/catalog'
import type { ProductPage } from '../product/catalog'
import { productDetailQuery } from '../product/detail'
import type { ProductDetail } from '../product/detail'
import { createReviewApi } from './api'
import { invalidateProductRatingQueries, reviewMutations, reviewQueries } from './queries'

const target = 26
const qualified = productsQuery('rating_min=4.5&sort=rating_desc', 1, 12)
const ascending = productsQuery('sort=rating_asc', 1, 12)
const secondPage = productsQuery('sort=rating_desc', 2, 12)
const numeric = productDetailQuery(String(target))
const legacy = productDetailQuery('rating-target')

function setup(initial: number | null) {
  let average = initial
  let failReads = false
  const client = new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, gcTime: Infinity, retry: false },
      mutations: { retry: 3 },
    },
  })
  const pair = (id: number) => ({
    rating_average: id === target ? average : null,
    rating_count: id === target && average !== null ? 1 : 0,
  })
  const detail = () => ({
    ...fixtureProductDetail(String(target))!,
    slug: 'rating-target',
    ...pair(target),
  })
  const read = vi.spyOn(api, 'request').mockImplementation(async (path, options) => {
    if (failReads) throw new ApiError('NETWORK_ERROR', 'Read failed')
    if (path === '/products')
      return fixtureProductPage(
        options?.query ?? new URLSearchParams(),
        false,
        productFixtures,
        categoryFixture.items,
        pair,
      )
    if (path === `/products/${target}` || path === '/products/rating-target') return detail()
    throw new Error(`Unexpected rating test read: ${path}`)
  })
  const write = vi.fn(async (path: string, options?: { method?: string }): Promise<unknown> => {
    const hidden = path.endsWith('/hide')
    average = hidden || options?.method === 'DELETE' ? null : 5
    if (options?.method === 'DELETE') return undefined
    if (path.startsWith('/admin/'))
      return {
        ...adminReviewFixture,
        product_id: target,
        product_slug: 'rating-target',
        rating: 5,
        version: 2,
        is_hidden: hidden,
        hidden_reason: hidden ? 'Причина' : null,
        hidden_at: hidden ? adminReviewFixture.updated_at : null,
        hidden_by: hidden ? 3 : null,
      }
    return {
      ...ownReviewFixture,
      product_id: target,
      rating: 5,
      version: options?.method === 'PUT' ? 2 : 1,
    }
  })
  return {
    client,
    read,
    write,
    detail,
    mutations: reviewMutations(client, createReviewApi({ request: write })),
    setAverage: (value: number | null) => {
      average = value
    },
    failReads: (value: boolean) => {
      failReads = value
    },
    seed: async () => {
      await Promise.all([
        client.fetchQuery(numeric),
        client.fetchQuery(legacy),
        client.fetchQuery(qualified),
        client.fetchQuery(ascending),
        client.fetchQuery(secondPage),
      ])
      for (const key of [
        ['catalog', 'categories'],
        ['catalog', 'filters'],
        ['cart'],
        ['private', 'staff', 'inventory'],
      ])
        client.setQueryData(key, { unchanged: true })
    },
    dispose: () => {
      client.clear()
      read.mockRestore()
    },
  }
}

it.each([
  ['create', null, 5],
  ['update', 4, 5],
  ['delete', 5, null],
  ['hide', 5, null],
  ['restore', null, 5],
] as const)(
  'refreshes inactive catalog pages and both detail addresses after %s',
  async (command, initial, expected) => {
    const h = setup(initial)
    try {
      await h.seed()
      const m = h.mutations
      if (command === 'create')
        await new MutationObserver(h.client, m.create(target)).mutate({ rating: 5 })
      if (command === 'update')
        await new MutationObserver(h.client, m.update(41)).mutate({ rating: 5, version: 1 })
      if (command === 'delete') await new MutationObserver(h.client, m.delete(41)).mutate(1)
      if (command === 'hide')
        await new MutationObserver(h.client, m.hide(41)).mutate({ version: 1, reason: 'Причина' })
      if (command === 'restore')
        await new MutationObserver(h.client, m.restore(41)).mutate({ version: 1 })
      for (const key of [numeric.queryKey, legacy.queryKey])
        expect(h.client.getQueryData<ProductDetail>(key)).toMatchObject({
          rating_average: expected,
          rating_count: expected === null ? 0 : 1,
        })
      const filtered = h.client.getQueryData<ProductPage>(qualified.queryKey)!
      expect(filtered.total).toBe(expected === null ? 0 : 1)
      expect(filtered.items.map((item) => item.id)).toEqual(expected === null ? [] : [target])
      expect(h.client.getQueryData<ProductPage>(ascending.queryKey)?.items[0]?.id).toBe(
        expected === null ? 1 : target,
      )
      expect(h.client.getQueryData<ProductPage>(secondPage.queryKey)?.items[0]?.id).toBe(
        expected === null ? 13 : 12,
      )
      for (const key of [
        ['catalog', 'categories'],
        ['catalog', 'filters'],
        ['cart'],
        ['private', 'staff', 'inventory'],
      ])
        expect(h.client.getQueryState(key)?.isInvalidated).toBe(false)
      expect(h.write).toHaveBeenCalledTimes(1)
    } finally {
      h.dispose()
    }
  },
)

it.each([String(target), 'rating-target'])(
  'cancels an initial read of %s and ignores its late pre-write response',
  async (slug) => {
    const h = setup(null)
    let release: ((value: unknown) => void) | undefined
    let oldSignal: AbortSignal | undefined
    let reads = 0
    const old = h.detail()
    h.read.mockImplementation(async (_path, options) => {
      if (++reads === 1) {
        oldSignal = options?.signal
        return new Promise<unknown>((resolve) => {
          release = resolve
        })
      }
      return h.detail()
    })
    const query = productDetailQuery(slug)
    const observer = new QueryObserver(h.client, query)
    const unsubscribe = observer.subscribe(() => undefined)
    try {
      await vi.waitFor(() => expect(release).toBeDefined())
      h.setAverage(5)
      await invalidateProductRatingQueries(h.client)
      expect(oldSignal?.aborted).toBe(true)
      expect(h.client.getQueryData<ProductDetail>(query.queryKey)?.rating_average).toBe(5)
      release?.(old)
      await vi.waitFor(() =>
        expect(h.client.getQueryData<ProductDetail>(query.queryKey)?.rating_average).toBe(5),
      )
      expect(reads).toBe(2)
    } finally {
      unsubscribe()
      h.dispose()
    }
  },
)

it('keeps a confirmed write successful when rating reads fail and retries only the read', async () => {
  const h = setup(null)
  try {
    await h.seed()
    h.failReads(true)
    await expect(
      new MutationObserver(h.client, h.mutations.create(target)).mutate({ rating: 5 }),
    ).resolves.toMatchObject({ rating: 5 })
    expect(h.client.getQueryState(numeric.queryKey)?.status).toBe('error')
    expect(h.client.getQueryState(numeric.queryKey)?.error).toMatchObject({ code: 'NETWORK_ERROR' })
    expect(h.write).toHaveBeenCalledTimes(1)
    h.failReads(false)
    await h.client.refetchQueries({ queryKey: numeric.queryKey, exact: true })
    expect(h.client.getQueryData<ProductDetail>(numeric.queryKey)?.rating_average).toBe(5)
    expect(h.write).toHaveBeenCalledTimes(1)
  } finally {
    h.dispose()
  }
})

it.each([
  new ApiError('NETWORK_ERROR', 'Lost reply'),
  new ApiError('REVIEW_VERSION_CONFLICT', 'Conflict', 409),
  new ApiError('REVIEW_NOT_FOUND', 'Missing', 404),
])(
  'rereads public state after %s without touching private review data or repeating the write',
  async (error) => {
    const h = setup(null)
    try {
      await h.seed()
      const ownKey = reviewQueries.own(target, { id: 1, role: 'CUSTOMER' }).queryKey
      h.client.setQueryData(ownKey, null)
      h.write.mockImplementationOnce(async () => {
        h.setAverage(5)
        throw error
      })
      await expect(
        new MutationObserver(h.client, h.mutations.create(target)).mutate({ rating: 5 }),
      ).rejects.toBe(error)
      expect(h.client.getQueryData<ProductDetail>(numeric.queryKey)?.rating_average).toBe(5)
      expect(h.client.getQueryData<ProductPage>(qualified.queryKey)?.total).toBe(1)
      expect(h.client.getQueryState(ownKey)?.isInvalidated).toBe(false)
      expect(h.write).toHaveBeenCalledTimes(1)
    } finally {
      h.dispose()
    }
  },
)

it('does not invalidate or invent ratings after a rejected validation', async () => {
  const h = setup(null)
  try {
    await h.seed()
    const reads = h.read.mock.calls.length
    h.write.mockRejectedValueOnce(new ApiError('VALIDATION_ERROR', 'Invalid', 422))
    await expect(
      new MutationObserver(h.client, h.mutations.create(target)).mutate({ rating: 5 }),
    ).rejects.toMatchObject({ status: 422 })
    expect(h.read).toHaveBeenCalledTimes(reads)
    expect(h.client.getQueryData<ProductDetail>(numeric.queryKey)?.rating_average).toBeNull()
    expect(h.client.getQueryState(numeric.queryKey)?.isInvalidated).toBe(false)
  } finally {
    h.dispose()
  }
})
