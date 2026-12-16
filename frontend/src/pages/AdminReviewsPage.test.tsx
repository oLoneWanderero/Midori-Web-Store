import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { currentUserQueryKey } from '../entities/user/model'
import type { CurrentUser } from '../entities/user/model'
import { adminReviewFixture, reviewAdmin } from '../test/reviews'

function setup(path: string, actor: CurrentUser | null = reviewAdmin) {
  const records = Array.from({ length: 13 }, (_, index) => ({
    ...adminReviewFixture,
    id: index + 1,
    is_hidden: index === 12,
    hidden_reason: index === 12 ? 'Причина' : null,
    hidden_at: index === 12 ? adminReviewFixture.created_at : null,
    hidden_by: index === 12 ? 3 : null,
  }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/auth/me'))
        return actor
          ? Response.json(actor)
          : Response.json({ error: { code: 'AUTH_REQUIRED', message: 'Вход' } }, { status: 401 })
      if (url.pathname.endsWith('/cart'))
        return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
      const page = Number(url.searchParams.get('page') ?? 1)
      const product = url.searchParams.get('product_id')
      const hidden = url.searchParams.get('is_hidden')
      const filtered = records.filter(
        (item) =>
          (product === null || String(item.product_id) === product) &&
          (hidden === null || item.is_hidden === (hidden === 'true')),
      )
      return Response.json({
        items: filtered.slice((page - 1) * 10, page * 10),
        total: filtered.length,
        page,
        page_size: 10,
      })
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  client.setQueryData(currentUserQueryKey, actor)
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

describe('administrator review route', () => {
  beforeEach(() => vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined))
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('opens from administration, filters by product and explicit false, and preserves filters on pagination', async () => {
    const router = setup('/admin')
    await userEvent.click(await screen.findByRole('link', { name: 'Открыть отзывы' }))
    await screen.findByRole('region', { name: 'Отзывы для модерации' })
    await userEvent.type(screen.getByLabelText('Номер товара'), '7')
    await userEvent.selectOptions(screen.getByLabelText('Состояние модерации'), 'visible')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(router.state.location.search).toBe('?product_id=7&is_hidden=false'))
    expect(await screen.findByText('Найдено отзывов: 12')).toBeVisible()
    await userEvent.click(screen.getByRole('link', { name: 'Следующая' }))
    expect(await screen.findByText('Страница 2 из 2')).toBeVisible()
    expect(router.state.location.search).toBe('?product_id=7&is_hidden=false&page=2')
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([input]) => new URL(input.toString()).searchParams.get('is_hidden') === 'false',
        ),
    ).toBe(true)
  })
  it('shows an empty filter result and provides a way back from a page past the end', async () => {
    const router = setup('/admin/reviews?page=99')
    expect(
      await screen.findByRole('heading', { name: 'На этой странице нет отзывов' }),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'К первой странице' }))
    await screen.findByRole('region', { name: 'Отзывы для модерации' })
    await userEvent.type(screen.getByLabelText('Номер товара'), '999')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(await screen.findByRole('heading', { name: 'Отзывы не найдены' })).toBeVisible()
    expect(router.state.location.search).toBe('?product_id=999')
  })
  it.each(['STAFF', 'CUSTOMER', null] as const)(
    'rejects role %s without requesting administrative review data',
    async (role) => {
      setup('/admin/reviews', role === null ? null : { ...reviewAdmin, role })
      await waitFor(() => {
        expect(
          screen.getByRole('heading', {
            level: 1,
            name: role === null ? 'Вход' : 'Недостаточно прав',
          }),
        ).toBeVisible()
      })
      expect(
        vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/admin/reviews')),
      ).toBe(false)
    },
  )
})
