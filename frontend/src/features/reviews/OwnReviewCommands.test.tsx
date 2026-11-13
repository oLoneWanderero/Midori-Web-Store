import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnReview } from '../../entities/review/model'
import { reviewQueries } from '../../entities/review/queries'
import { currentUserQueryKey } from '../../entities/user/model'
import { parseProductDetail, productDetailQuery } from '../../entities/product/detail'
import { fixtureProductDetail } from '../../shared/api/testing/products'
import { ownReviewFixture, reviewCustomer } from '../../test/reviews'
import { ReviewComposer } from './ReviewComposer'

let current: OwnReview | null
let client: QueryClient
const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method !== 'GET')
const failure = (code: string, status: number, details = {}) =>
  Response.json({ error: { code, message: 'private trace', details } }, { status })

async function transport(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input))
  if (url.pathname.endsWith('/auth/me')) return Response.json(reviewCustomer)
  if (init?.method === 'POST') {
    const body = JSON.parse(init.body as string)
    current = { ...ownReviewFixture, ...body }
    return Response.json(current, { status: 201 })
  }
  if (init?.method === 'PUT') {
    const body = JSON.parse(init.body as string)
    current = { ...current!, ...body, version: body.version + 1 }
    return Response.json(current)
  }
  if (init?.method === 'DELETE') {
    current = null
    return new Response(null, { status: 204 })
  }
  return Response.json({ review: current })
}
function setup(review: OwnReview | null = null) {
  current = review
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: 3 } },
  })
  client.setQueryData(currentUserQueryKey, reviewCustomer)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReviewComposer productId={7} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
async function draft(text = '  <b>Чай</b>\r\n🍵  ') {
  fireEvent.click(await screen.findByRole('radio', { name: '5 из 5' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: text },
  })
}
async function edit(text = 'Моя редакция') {
  await userEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
  await draft(text)
}
async function openDelete() {
  await userEvent.click(await screen.findByRole('button', { name: 'Удалить отзыв' }))
  return screen.getByRole('dialog', { name: 'Удалить отзыв?' })
}

async function cachePublicRating() {
  const query = {
    ...productDetailQuery('7'),
    queryFn: async () =>
      parseProductDetail({
        ...fixtureProductDetail('7'),
        rating_average: current && !current.is_hidden ? current.rating : null,
        rating_count: current && !current.is_hidden ? 1 : 0,
      }),
  }
  await client.fetchQuery(query)
  return () => client.getQueryData(query.queryKey)
}

describe('author review commands', () => {
  beforeEach(() => {
    document.cookie = 'csrf_token=token; Path=/'
    vi.stubGlobal('fetch', vi.fn(transport))
  })
  afterEach(() => {
    client?.clear()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })
  it('publishes normalized data after a fresh actor check and refreshes all review scopes', async () => {
    setup()
    const publicRating = await cachePublicRating()
    const publicKey = reviewQueries.product(7).queryKey
    const adminKey = reviewQueries.adminList({ id: 3, role: 'ADMIN' }).queryKey
    client.setQueryData(publicKey, { items: [], total: 0, page: 1, page_size: 10 })
    client.setQueryData(adminKey, { items: [], total: 0, page: 1, page_size: 10 })
    await draft()
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    expect(await screen.findByText('Отзыв сохранён.')).toBeVisible()
    expect(document.querySelector('.review-card__comment')?.textContent).toBe('<b>Чай</b>\n🍵')
    expect(document.querySelector('.review-card b')).toBeNull()
    expect(writes()).toHaveLength(1)
    expect(JSON.parse(writes()[0]![1]!.body as string)).toEqual({
      rating: 5,
      comment: '<b>Чай</b>\n🍵',
    })
    expect(new Headers(writes()[0]![1]!.headers).get('X-CSRF-Token')).toBe('token')
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/auth/me'))).toBe(true)
    expect(client.getQueryState(publicKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(adminKey)?.isInvalidated).toBe(true)
    expect(screen.getByRole('heading', { name: 'Ваш отзыв' })).toHaveFocus()
    expect(publicRating()).toMatchObject({ rating_average: 5, rating_count: 1 })
  })
  it('requires a rating before sending and accepts a rating without a comment', async () => {
    setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Опубликовать отзыв' }))
    expect(await screen.findByText('Выберите оценку от 1 до 5.')).toBeVisible()
    expect(writes()).toHaveLength(0)
    await draft('   ')
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    await screen.findByText('Отзыв сохранён.')
    expect(JSON.parse(writes()[0]![1]!.body as string)).toEqual({ rating: 5, comment: null })
  })
  it('keeps the fields and focuses safe server validation errors without exposing details', async () => {
    setup()
    vi.mocked(fetch).mockImplementation((url, init) =>
      init?.method === 'POST'
        ? Promise.resolve(
            failure('VALIDATION_ERROR', 422, {
              fields: { comment: 'private trace', password: 'secret' },
            }),
          )
        : transport(url, init),
    )
    await draft('Мой текст')
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    expect(
      await screen.findByText('Проверьте текст комментария и ограничение 2000 символов.'),
    ).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Мой текст')
    expect(screen.getByRole('textbox')).toHaveFocus()
    expect(screen.queryByText(/private trace|secret/)).toBeNull()
    vi.mocked(fetch).mockImplementation(transport)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Исправлено' } })
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    expect(await screen.findByText('Отзыв сохранён.')).toBeVisible()
  })
  it('blocks duplicate submissions and cancellation throughout a pending write', async () => {
    setup()
    let resolve!: (value: Response) => void
    vi.mocked(fetch).mockImplementation((url, init) =>
      init?.method === 'POST'
        ? new Promise((done) => {
            resolve = done
          })
        : transport(url, init),
    )
    await draft('Один запрос')
    const button = screen.getByRole('button', { name: 'Опубликовать отзыв' })
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(screen.getByRole('textbox')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отменить изменения' })).toBeDisabled()
    await act(async () => {
      current = { ...ownReviewFixture, rating: 5, comment: 'Один запрос' }
      resolve(Response.json(current))
    })
    expect(await screen.findByText('Отзыв сохранён.')).toBeVisible()
  })
  it.each(['network', 'invalid', 'server'] as const)(
    'reconciles a %s lost creation response without another POST',
    async (kind) => {
      setup()
      const publicRating = await cachePublicRating()
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        if (init?.method !== 'POST') return transport(url, init)
        await transport(url, init)
        if (kind === 'network') throw new TypeError('lost after commit')
        return kind === 'invalid'
          ? Response.json({ invalid: true })
          : failure('INTERNAL_ERROR', 500)
      })
      await draft('Сохранено')
      await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить результат')
      expect(screen.getByRole('textbox')).toHaveValue('Сохранено')
      expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
      expect(screen.getByRole('radio', { name: '5 из 5' })).toBeDisabled()
      await userEvent.type(screen.getByRole('textbox'), 'Эти новые правки не должны потеряться')
      expect(screen.getByRole('textbox')).toHaveValue('Сохранено')
      expect(screen.getByRole('button', { name: 'Опубликовать отзыв' })).toBeDisabled()
      await waitFor(() =>
        expect(publicRating()).toMatchObject({ rating_average: 5, rating_count: 1 }),
      )
      await userEvent.click(screen.getByRole('button', { name: 'Проверить состояние отзыва' }))
      expect(await screen.findByText('Отзыв уже сохранён на сервере.')).toBeVisible()
      expect(writes()).toHaveLength(1)
    },
  )
  it('preserves an uncertain draft across background reads and failed reconciliation', async () => {
    setup()
    let checkingFails = false
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'POST') {
        await transport(url, init)
        throw new TypeError('lost')
      }
      if (checkingFails && String(url).endsWith('/reviews/me')) return failure('UNAVAILABLE', 503)
      return transport(url, init)
    })
    await draft('Сохранить черновик')
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    await screen.findByRole('alert')
    await act(async () => {
      await client.invalidateQueries({ queryKey: reviewQueries.own(7, reviewCustomer).queryKey })
    })
    expect(screen.getByRole('textbox')).toHaveValue('Сохранить черновик')
    checkingFails = true
    await userEvent.click(screen.getByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await screen.findByText(/Не удалось проверить состояние отзыва/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Опубликовать отзыв' })).toBeDisabled()
    expect(writes()).toHaveLength(1)
    checkingFails = false
    await userEvent.click(screen.getByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await screen.findByText('Отзыв уже сохранён на сервере.')).toBeVisible()
  })
  it('reconciles an existing review and requires explicit confirmation to apply the draft', async () => {
    setup()
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'POST') {
        current = ownReviewFixture
        return failure('REVIEW_ALREADY_EXISTS', 409)
      }
      return transport(url, init)
    })
    await draft('Моя новая редакция')
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(
      await screen.findByRole('region', { name: 'Актуальный отзыв на сервере' }),
    ).toHaveTextContent('Мой отзыв.')
    expect(screen.getByRole('textbox')).toHaveValue('Моя новая редакция')
    expect(writes()).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить мою редакцию' }))
    await screen.findByText('Отзыв сохранён.')
    expect(writes()[1]![1]!.method).toBe('PUT')
    expect(JSON.parse(writes()[1]![1]!.body as string)).toMatchObject({
      version: 1,
      comment: 'Моя новая редакция',
    })
  })
  it('preserves edits through a version conflict and does not restore a hidden review', async () => {
    setup(ownReviewFixture)
    let first = true
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'PUT' && first) {
        first = false
        current = {
          ...ownReviewFixture,
          version: 3,
          comment: 'Другая редакция',
          is_hidden: true,
          hidden_reason: 'Причина',
        }
        return failure('REVIEW_VERSION_CONFLICT', 409)
      }
      return transport(url, init)
    })
    await edit()
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await screen.findByText('Другая редакция')).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Моя редакция')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить мою редакцию' }))
    expect(await screen.findByText('Отзыв сохранён.')).toBeVisible()
    expect(current).toMatchObject({
      version: 4,
      is_hidden: true,
      hidden_reason: 'Причина',
      comment: 'Моя редакция',
    })
    expect(JSON.parse(writes()[1]![1]!.body as string)).toEqual({
      version: 3,
      rating: 5,
      comment: 'Моя редакция',
    })
  })
  it('confirms a lost update response by reading the same immutable review id', async () => {
    setup(ownReviewFixture)
    const publicRating = await cachePublicRating()
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'PUT') {
        await transport(url, init)
        throw new TypeError('lost')
      }
      return transport(url, init)
    })
    await edit()
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await screen.findByText('Отзыв уже сохранён на сервере.')).toBeVisible()
    expect(writes()).toHaveLength(1)
    expect(publicRating()).toMatchObject({ rating_average: 5, rating_count: 1 })
  })
  it('preserves a removed review draft and requires explicit publication of a new record', async () => {
    setup(ownReviewFixture)
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'PUT') {
        current = null
        return failure('REVIEW_NOT_FOUND', 404)
      }
      return transport(url, init)
    })
    await edit()
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await screen.findByText(/при отправке будет опубликован новый отзыв/)).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Моя редакция')
    expect(writes()).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать новый отзыв' }))
    expect(await screen.findByText('Отзыв сохранён.')).toBeVisible()
    expect(writes()[1]![1]!.method).toBe('POST')
  })
  it('requires deletion confirmation, supports cancel and refreshes after 204', async () => {
    setup(ownReviewFixture)
    const publicRating = await cachePublicRating()
    let dialog = await openDelete()
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus()
    expect(writes()).toHaveLength(0)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    dialog = await openDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
    expect(await screen.findByText('Отзыв удалён.')).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Оставить отзыв' })).toBeEnabled()
    const [url, init] = writes()[0]!
    expect(new URL(String(url)).pathname).toBe('/api/v1/reviews/41')
    expect(new URL(String(url)).search).toBe('?version=1')
    expect(init?.method).toBe('DELETE')
    expect(publicRating()).toMatchObject({ rating_average: null, rating_count: 0 })
  })
  it.each([null, { ...ownReviewFixture, id: 42, version: 1, comment: 'Новый отзыв' }])(
    'never deletes a replacement after an uncertain old DELETE (%j)',
    async (replacement) => {
      setup(ownReviewFixture)
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        if (init?.method === 'DELETE') {
          current = replacement
          throw new TypeError('lost')
        }
        return transport(url, init)
      })
      const dialog = await openDelete()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
      await userEvent.click(
        await screen.findByRole('button', { name: 'Проверить состояние отзыва' }),
      )
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(writes()).toHaveLength(1)
      expect(current).toEqual(replacement)
      if (replacement) expect(screen.getByText('Новый отзыв')).toBeVisible()
      else expect(screen.getByText('Отзыва больше нет.')).toBeVisible()
    },
  )
  it('requires another confirmation after checking a changed deletion version', async () => {
    setup(ownReviewFixture)
    let first = true
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE' && first) {
        first = false
        current = { ...ownReviewFixture, version: 2, comment: 'Актуальный текст' }
        return failure('REVIEW_VERSION_CONFLICT', 409)
      }
      return transport(url, init)
    })
    const dialog = await openDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await within(dialog).findByText('Актуальный текст')).toBeVisible()
    expect(writes()).toHaveLength(1)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
    expect(await screen.findByText('Отзыв удалён.')).toBeVisible()
    expect(new URL(String(writes()[1]![0])).search).toBe('?version=2')
  })
  it('does not treat a product 404 during reconciliation as a confirmed deletion', async () => {
    setup(ownReviewFixture)
    let unavailable = false
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE') {
        unavailable = true
        throw new TypeError('lost')
      }
      if (unavailable && String(url).endsWith('/reviews/me'))
        return failure('PRODUCT_NOT_FOUND', 404)
      return transport(url, init)
    })
    const dialog = await openDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Проверить состояние отзыва' }))
    expect(await screen.findByText(/Товар недоступен, проверить отзыв не удалось/)).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Удалить отзыв' })).toBeDisabled()
    expect(writes()).toHaveLength(1)
    expect(screen.queryByText('Отзыв удалён.')).toBeNull()
  })
  it('does not send a write when the fresh session belongs to another user', async () => {
    setup()
    vi.mocked(fetch).mockImplementation((url, init) =>
      String(url).endsWith('/auth/me')
        ? Promise.resolve(Response.json({ ...reviewCustomer, id: 9 }))
        : transport(url, init),
    )
    await draft('Текст прежнего автора')
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
    await waitFor(() => expect(client.getQueryData(currentUserQueryKey)).toMatchObject({ id: 9 }))
    expect(writes()).toHaveLength(0)
  })
})
