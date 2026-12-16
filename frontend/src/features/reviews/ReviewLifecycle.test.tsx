import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../../app/providers/query-client'
import type { CurrentUser } from '../../entities/user/model'
import { currentUserQuery, currentUserQueryKey } from '../../entities/user/model'
import type { OwnReview } from '../../entities/review/model'
import { reviewQueries } from '../../entities/review/queries'
import { parseProductDetail, productDetailQuery } from '../../entities/product/detail'
import { fixtureProductDetail } from '../../shared/api/testing/products'
import {
  applyAuthenticatedSession,
  beginSessionTransition,
  clearAuthenticatedSession,
} from '../auth/session-cache'
import {
  adminReviewFixture,
  ownReviewFixture,
  reviewAdmin,
  reviewCustomer,
} from '../../test/reviews'
import { AdminReviewsPage } from '../../pages/AdminReviewsPage'
import { ProductPage } from '../../pages/ProductPage'
import { AccessGate } from '../auth/AccessGate'
import { ReviewComposer } from './ReviewComposer'
import { ProductReviews } from './ProductReviews'

const cart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' as const }
let client: ReturnType<typeof createQueryClient>
let actor: CurrentUser | null
let own: OwnReview | null
let hiddenProduct: boolean
let authFailure: { code: string; status: number } | null
const fail = (code: string, status: number) =>
  Response.json({ error: { code, message: 'private internal details' } }, { status })
const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method !== 'GET')
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function transport(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input))
  if (url.pathname.endsWith('/auth/me'))
    return authFailure
      ? fail(authFailure.code, authFailure.status)
      : actor
        ? Response.json(actor)
        : fail('AUTH_REQUIRED', 401)
  if (url.pathname.includes('/admin/reviews')) {
    if (!actor) return fail('AUTH_REQUIRED', 401)
    if (actor.role !== 'ADMIN') return fail('FORBIDDEN', 403)
    return Response.json({ items: [adminReviewFixture], total: 1, page: 1, page_size: 10 })
  }
  if (url.pathname.endsWith('/reviews/me')) {
    if (authFailure) return fail(authFailure.code, authFailure.status)
    if (!actor) return fail('AUTH_REQUIRED', 401)
    return hiddenProduct && !own ? fail('PRODUCT_NOT_FOUND', 404) : Response.json({ review: own })
  }
  if (init?.method === 'PUT') {
    own = { ...own!, ...JSON.parse(init.body as string), version: own!.version + 1 }
    return Response.json(own)
  }
  if (/\/products\/7\/reviews$/.test(url.pathname)) {
    if (hiddenProduct) return fail('PRODUCT_NOT_FOUND', 404)
    return Response.json({
      items: [
        {
          id: 71,
          author_name: 'Другой автор',
          rating: 5,
          comment: 'Публичный отзыв',
          created_at: ownReviewFixture.created_at,
          updated_at: ownReviewFixture.updated_at,
        },
      ],
      total: 1,
      page: Number(url.searchParams.get('page')),
      page_size: 10,
    })
  }
  if (url.pathname.endsWith('/products/7'))
    return hiddenProduct
      ? fail('PRODUCT_NOT_FOUND', 404)
      : Response.json({ ...fixtureProductDetail('7'), slug: '7' })
  throw new Error(`Unexpected request: ${url.pathname}`)
}
function setup({
  page = false,
  admin = false,
  record = null,
}: { page?: boolean; admin?: boolean; record?: OwnReview | null } = {}) {
  actor = admin ? reviewAdmin : reviewCustomer
  own = record
  client = createQueryClient()
  client.setDefaultOptions({
    queries: { retry: false, staleTime: 30_000, gcTime: Infinity },
    mutations: { retry: 3 },
  })
  applyAuthenticatedSession(client, actor, cart)
  const router = createMemoryRouter(
    [
      {
        path: '/products/:productSlug',
        element: page ? (
          <ProductPage />
        ) : (
          <ProductReviews productId={7}>
            <ReviewComposer productId={7} />
          </ProductReviews>
        ),
      },
      {
        element: <AccessGate roles={['ADMIN']} />,
        children: [{ path: '/admin/reviews', element: <AdminReviewsPage /> }],
      },
      { path: '/login', element: <h1>Вход</h1> },
    ],
    {
      initialEntries: [
        admin ? '/admin/reviews' : '/products/7?reviews_page=2#product-reviews-title',
      ],
    },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
async function draft(text = 'Личный черновик') {
  fireEvent.click(await screen.findByRole('radio', { name: '5 из 5' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: text },
  })
}
async function refreshIdentity() {
  await act(async () => {
    await client.fetchQuery({ ...currentUserQuery, staleTime: 0 }).catch(() => undefined)
  })
}

describe('review session and product lifecycle', () => {
  beforeEach(() => {
    hiddenProduct = false
    authFailure = null
    document.cookie = 'csrf_token=token; Path=/'
    vi.stubGlobal('fetch', vi.fn(transport))
  })
  afterEach(() => {
    client?.clear()
    vi.unstubAllGlobals()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
  })
  it('keeps a draft on ordinary identity refresh and removes it on account switch', async () => {
    setup()
    await draft()
    await refreshIdentity()
    expect(screen.getByRole('textbox')).toHaveValue('Личный черновик')
    await act(async () => {
      actor = { ...reviewCustomer, id: 9, name: 'Другой пользователь' }
      applyAuthenticatedSession(client, actor, cart)
    })
    expect(await screen.findByRole('textbox')).toHaveValue('')
    expect(screen.queryByText('Личный черновик')).toBeNull()
  })
  it('resets the draft after logout and a new login to the same account', async () => {
    setup()
    await draft()
    await act(async () => {
      await beginSessionTransition(client)
    })
    expect(screen.queryByRole('textbox')).toBeNull()
    await act(async () => {
      clearAuthenticatedSession(client)
      applyAuthenticatedSession(client, reviewCustomer, cart)
    })
    expect(await screen.findByRole('textbox')).toHaveValue('')
  })
  it('does not dispatch an old command after the same account logs in during its session check', async () => {
    setup()
    await draft()
    const check = deferred<Response>()
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input).endsWith('/auth/me') ? check.promise : transport(input, init),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/auth/me'))).toBe(
        true,
      ),
    )
    await act(async () => {
      clearAuthenticatedSession(client)
      applyAuthenticatedSession(client, reviewCustomer, cart)
      check.resolve(Response.json(reviewCustomer))
    })
    expect(await screen.findByRole('textbox')).toHaveValue('')
    expect(writes()).toHaveLength(0)
  })
  it('ignores a late successful write from an earlier login to the same account', async () => {
    setup()
    let publicRating: number | null = null
    const detail = {
      ...productDetailQuery('7'),
      queryFn: async () =>
        parseProductDetail({
          ...fixtureProductDetail('7'),
          rating_average: publicRating,
          rating_count: publicRating === null ? 0 : 1,
        }),
    }
    await client.fetchQuery(detail)
    await draft()
    const reply = deferred<Response>()
    vi.mocked(fetch).mockImplementation((input, init) =>
      init?.method === 'POST' ? reply.promise : transport(input, init),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    await act(async () => {
      clearAuthenticatedSession(client)
      applyAuthenticatedSession(client, reviewCustomer, cart)
    })
    await screen.findByRole('textbox')
    await act(async () => {
      publicRating = 5
      reply.resolve(Response.json({ ...ownReviewFixture, rating: 5, comment: 'Прежний сеанс' }))
    })
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(client.getQueryData(reviewQueries.own(7, reviewCustomer).queryKey)).toBeNull()
    expect(screen.queryByText('Прежний сеанс')).toBeNull()
    expect(screen.queryByText('Отзыв сохранён.')).toBeNull()
    expect(client.getMutationCache().getAll()).toEqual([])
    await waitFor(() =>
      expect(client.getQueryData(detail.queryKey)).toMatchObject({
        rating_average: 5,
        rating_count: 1,
      }),
    )
  })
  it.each(['data', 'expired'] as const)(
    'does not attach a late own %s response after account changes away and back',
    async (kind) => {
      const reply = deferred<Response>()
      let first = true
      vi.mocked(fetch).mockImplementation((input, init) => {
        if (String(input).endsWith('/reviews/me') && first) {
          first = false
          return reply.promise
        }
        return transport(input, init)
      })
      setup()
      await waitFor(() =>
        expect(
          vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/reviews/me')),
        ).toBe(true),
      )
      await act(async () => {
        clearAuthenticatedSession(client)
        applyAuthenticatedSession(client, { ...reviewCustomer, id: 9 }, cart)
        applyAuthenticatedSession(client, reviewCustomer, cart)
      })
      expect(await screen.findByRole('textbox')).toHaveValue('')
      await act(async () => {
        reply.resolve(
          kind === 'expired'
            ? fail('AUTH_REQUIRED', 401)
            : Response.json({ review: { ...ownReviewFixture, comment: 'Старый приватный ответ' } }),
        )
      })
      expect(await screen.findByRole('textbox')).toHaveValue('')
      expect(screen.queryByText('Старый приватный ответ')).toBeNull()
      expect(client.getQueryData(currentUserQueryKey)).toMatchObject({ id: reviewCustomer.id })
    },
  )
  it.each([
    { code: 'SESSION_EXPIRED', status: 401 },
    { code: 'ACCOUNT_BLOCKED', status: 403 },
    { code: 'USER_BLOCKED', status: 403 },
  ])('clears private review data on $code and keeps public data', async (failure) => {
    setup({ record: { ...ownReviewFixture, is_hidden: true, hidden_reason: 'Личная причина' } })
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
    await draft()
    authFailure = failure
    await refreshIdentity()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText('Личная причина')).toBeNull()
    expect(
      client
        .getQueriesData({ queryKey: ['private', 'reviews'] })
        .filter(([, data]) => data !== undefined),
    ).toEqual([])
    expect(client.getQueriesData({ queryKey: ['reviews', 'product', 7] }).length).toBeGreaterThan(0)
    if (failure.status === 401) {
      expect(screen.getByText(/Сеанс завершён/)).toBeVisible()
      const routerLink = screen.getByRole('link', { name: 'Войти снова' })
      expect(routerLink).toHaveAttribute('href', '/login')
    } else expect(screen.getByText(/Доступ к аккаунту ограничен/)).toBeVisible()
    expect(screen.queryByText('private internal details')).toBeNull()
  })
  it('clears an expired private read even if the identity refresh then fails offline', async () => {
    setup({ record: ownReviewFixture })
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input).endsWith('/reviews/me')
        ? Promise.resolve(fail('AUTH_REQUIRED', 401))
        : String(input).endsWith('/auth/me')
          ? Promise.reject(new TypeError('offline'))
          : transport(input, init),
    )
    await act(async () => {
      await client.invalidateQueries({ queryKey: reviewQueries.own(7, reviewCustomer).queryKey })
    })
    expect(await screen.findByText('Не удалось проверить вход для отзыва.')).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(client.getQueriesData({ queryKey: ['private', 'reviews'] })).toEqual([])
  })
  it('removes the administrator dialog and private list after a role downgrade', async () => {
    setup({ admin: true })
    await userEvent.click(await screen.findByRole('button', { name: 'Скрыть отзыв' }))
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Причина скрытия' }),
      'Личная причина администратора',
    )
    actor = { ...reviewAdmin, role: 'STAFF' }
    await refreshIdentity()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Недостаточно прав' })).toBeVisible(),
    )
    expect(
      client
        .getQueriesData({ queryKey: ['private', 'reviews'] })
        .filter(([, data]) => data !== undefined),
    ).toEqual([])
    expect(writes()).toHaveLength(0)
  })
  it('ignores a delayed moderation result after an administrator logs in again', async () => {
    setup({ admin: true })
    await userEvent.click(await screen.findByRole('button', { name: 'Скрыть отзыв' }))
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Причина скрытия' }),
      'Прежняя причина',
    )
    const reply = deferred<Response>()
    vi.mocked(fetch).mockImplementation((input, init) =>
      init?.method === 'POST' ? reply.promise : transport(input, init),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    await act(async () => {
      clearAuthenticatedSession(client)
      applyAuthenticatedSession(client, reviewAdmin, cart)
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Скрыть отзыв' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.type(within(dialog).getByRole('textbox'), 'Новая причина')
    await act(async () => {
      reply.resolve(
        Response.json({
          ...adminReviewFixture,
          is_hidden: true,
          hidden_reason: 'Прежняя причина',
          hidden_at: ownReviewFixture.created_at,
          hidden_by: 3,
          version: 2,
        }),
      )
    })
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(within(dialog).getByRole('textbox')).toHaveValue('Новая причина')
    expect(client.getMutationCache().getAll()).toEqual([])
  })
  it('clears an author editor when its write reports an expired session', async () => {
    setup({ record: ownReviewFixture })
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
    await draft()
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') {
        authFailure = { code: 'SESSION_EXPIRED', status: 401 }
        return fail('SESSION_EXPIRED', 401)
      }
      return transport(input, init)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    expect(await screen.findByText(/Сеанс завершён/)).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(client.getQueriesData({ queryKey: ['private', 'reviews'] })).toEqual([])
  })
  it('removes a deletion confirmation on account change without carrying over its private text', async () => {
    setup({
      record: { ...ownReviewFixture, is_hidden: true, hidden_reason: 'Прежняя приватная причина' },
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Удалить отзыв' }))
    expect(screen.getByRole('dialog')).toBeVisible()
    await act(async () => {
      actor = { ...reviewCustomer, id: 9 }
      own = null
      applyAuthenticatedSession(client, actor, cart)
    })
    expect(await screen.findByRole('textbox')).toHaveValue('')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Прежняя приватная причина')).toBeNull()
    expect(writes()).toHaveLength(0)
  })
  it('rechecks administrator rights before dispatching moderation', async () => {
    setup({ admin: true })
    await userEvent.click(await screen.findByRole('button', { name: 'Скрыть отзыв' }))
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Причина скрытия' }),
      'Прежняя причина',
    )
    actor = { ...reviewAdmin, role: 'STAFF' }
    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writes()).toHaveLength(0)
    expect(client.getQueryData(currentUserQueryKey)).toMatchObject({ role: 'STAFF' })
  })
  it('reads, edits and offers deletion of an existing review on a direct archived numeric product URL', async () => {
    hiddenProduct = true
    setup({
      page: true,
      record: { ...ownReviewFixture, is_hidden: true, hidden_reason: 'Причина модерации' },
    })
    expect(await screen.findByRole('heading', { name: 'Товар не найден' })).toBeVisible()
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
    expect(screen.getByRole('textbox')).toHaveValue('Мой отзыв.')
    expect(screen.getByText(/Изменение оценки или текста не отменяет скрытие/)).toBeVisible()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Правка архивного отзыва' } })
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    expect(await screen.findByText('Отзыв сохранён.')).toBeVisible()
    expect(own).toMatchObject({ is_hidden: true, comment: 'Правка архивного отзыва' })
    expect(screen.getByRole('button', { name: 'Удалить отзыв' })).toBeEnabled()
  })
  it('preserves an open creation draft across archive/restore while preventing hidden product publication', async () => {
    setup({ page: true })
    await draft()
    hiddenProduct = true
    await act(async () => {
      await client.invalidateQueries({ queryKey: productDetailQuery('7').queryKey })
    })
    expect(await screen.findByRole('heading', { name: 'Товар не найден' })).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Личный черновик')
    expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Опубликовать отзыв' })).toBeDisabled()
    expect(client.getQueriesData({ queryKey: ['reviews', 'product', 7] })).toEqual([])
    hiddenProduct = false
    await userEvent.click(screen.getByRole('button', { name: 'Проверить доступность товара' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Опубликовать отзыв' })).toBeEnabled(),
    )
    expect(screen.getByRole('textbox')).toHaveValue('Личный черновик')
    expect(screen.queryByRole('heading', { name: 'Товар не найден' })).toBeNull()
    expect(writes()).toHaveLength(0)
  })
  it('disables a creation draft when only the public reviews endpoint reports unavailable', async () => {
    setup()
    await draft()
    hiddenProduct = true
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['reviews', 'product', 7] })
    })
    expect(await screen.findByRole('heading', { name: 'Отзывы недоступны' })).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Личный черновик')
    expect(screen.getByRole('button', { name: 'Опубликовать отзыв' })).toBeDisabled()
    expect(writes()).toHaveLength(0)
  })
  it('does not show a creation form on an unavailable product with no own review', async () => {
    hiddenProduct = true
    setup({ page: true })
    expect(await screen.findByRole('heading', { name: 'Ваш отзыв недоступен' })).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Опубликовать отзыв' })).toBeNull()
  })
})
