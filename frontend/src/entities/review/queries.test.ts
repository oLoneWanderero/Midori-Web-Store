import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { discardPrivateSessionData } from '../../features/auth/session-cache'
import { createReviewApi } from './api'
import { createReviewQueries, reviewMutations } from './queries'
import type { AdminReview, OwnReview } from './model'

const customer = { id: 1, role: 'CUSTOMER' as const }
const admin = { id: 3, role: 'ADMIN' as const }
const own: OwnReview = {
  id: 41,
  product_id: 7,
  rating: 5,
  comment: null,
  author_name: 'Анна',
  version: 1,
  is_hidden: false,
  hidden_reason: null,
  created_at: '2026-11-12T00:00:00Z',
  updated_at: '2026-11-12T00:00:00Z',
}
const moderation: AdminReview = {
  ...own,
  author_id: 1,
  product_name: 'Чай',
  product_slug: '7',
  hidden_at: null,
  hidden_by: null,
}
const publicPage = { items: [own], total: 1, page: 1, page_size: 10 }

describe('review query and mutation integration', () => {
  it('separates public pages, actors, roles, hidden=false and private scopes', async () => {
    const request = vi.fn().mockResolvedValue({ review: null })
    const queries = createReviewQueries(createReviewApi({ request }))
    expect(queries.product(7).queryKey).not.toEqual(queries.product(7, { page: 2 }).queryKey)
    expect(queries.own(7, customer).queryKey).not.toEqual(queries.own(7, admin).queryKey)
    expect(queries.own(7, customer).queryKey).not.toEqual(
      queries.own(7, { ...customer, role: 'ADMIN' }).queryKey,
    )
    expect(queries.adminList(admin).queryKey).not.toEqual(
      queries.adminList(admin, { isHidden: false }).queryKey,
    )
    expect(queries.own(7, null).enabled).toBe(false)
    expect(queries.adminList(customer).enabled).toBe(false)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await expect(client.fetchQuery(queries.own(7, null))).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    })
    await expect(client.fetchQuery(queries.adminList(customer))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(request).not.toHaveBeenCalled()
    client.setQueryData(queries.own(7, customer).queryKey, own)
    client.setQueryData(queries.adminDetail(41, admin).queryKey, moderation)
    client.setQueryData(queries.product(7).queryKey, publicPage)
    discardPrivateSessionData(client)
    expect(client.getQueryData(queries.own(7, customer).queryKey)).toBeUndefined()
    expect(client.getQueryData(queries.adminDetail(41, admin).queryKey)).toBeUndefined()
    expect(client.getQueryData(queries.product(7).queryKey)).toEqual(publicPage)
    client.clear()
  })

  it('invalidates all review pages/private views after success without invalidating unrelated data', async () => {
    const service = createReviewApi({ request: vi.fn().mockResolvedValue(own) })
    const queries = createReviewQueries(service)
    const client = new QueryClient()
    const keys = [
      queries.product(7).queryKey,
      queries.product(7, { page: 2 }).queryKey,
      queries.own(7, customer).queryKey,
      queries.adminList(admin).queryKey,
      queries.adminDetail(41, admin).queryKey,
    ]
    client.setQueryData(queries.product(7).queryKey, publicPage)
    client.setQueryData(queries.product(7, { page: 2 }).queryKey, {
      ...publicPage,
      items: [],
      page: 2,
    })
    client.setQueryData(queries.own(7, customer).queryKey, own)
    client.setQueryData(queries.adminList(admin).queryKey, { ...publicPage, items: [moderation] })
    client.setQueryData(queries.adminDetail(41, admin).queryKey, moderation)
    client.setQueryData(['catalog', 'categories'], {})
    await new MutationObserver(client, reviewMutations(client, service).create(7)).mutate({
      rating: 5,
    })
    keys.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(true))
    expect(client.getQueryState(['catalog', 'categories'])?.isInvalidated).toBe(false)
    client.clear()
  })

  it('never repeats a failed mutation even if global mutation retry is enabled', async () => {
    const request = vi.fn().mockRejectedValue(new TypeError('Connection lost'))
    const service = createReviewApi({ request })
    const client = new QueryClient({ defaultOptions: { mutations: { retry: 3 } } })
    const options = reviewMutations(client, service)
    for (const item of [
      options.create(7),
      options.update(41),
      options.delete(41),
      options.hide(41),
      options.restore(41),
    ])
      expect(item.retry).toBe(false)
    await expect(
      new MutationObserver(client, options.create(7)).mutate({ rating: 5 }),
    ).rejects.toThrow('Connection lost')
    expect(request).toHaveBeenCalledTimes(1)
    client.clear()
  })
})
