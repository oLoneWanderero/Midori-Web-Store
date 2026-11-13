import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUserQueryKey } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import { ReviewComposer } from './ReviewComposer'
import { ProductReviews } from './ProductReviews'

function setup(user: CurrentUser | null | undefined, withList = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  if (user !== undefined) client.setQueryData(currentUserQueryKey, user)
  const router = createMemoryRouter(
    [
      {
        path: '/products/:slug',
        element: withList ? (
          <ProductReviews productId={1}>
            <ReviewComposer productId={1} />
          </ProductReviews>
        ) : (
          <ReviewComposer productId={1} />
        ),
      },
      { path: '/login', element: <p>Вход</p> },
    ],
    {
      initialEntries: [
        {
          pathname: '/products/tea',
          search: '?reviews_page=2',
          hash: '#product-reviews-title',
          state: { catalogUrl: '/catalog?rating_min=4.5&sort=rating_desc&page=2' },
        },
      ],
    },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { client, router }
}
const author: CurrentUser = { id: 1, name: 'Анна', email: 'anna@example.com', role: 'CUSTOMER' }

describe('review author access', () => {
  beforeEach(() =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ review: null })),
    ),
  )
  afterEach(() => vi.unstubAllGlobals())
  it('offers a guest login with the complete product return address', async () => {
    const { router } = setup(null)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: 'Войти для отзыва' }))
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.state).toEqual({
      reason: 'required',
      returnTo: '/products/tea?reviews_page=2#product-reviews-title',
      catalogUrl: '/catalog?rating_min=4.5&sort=rating_desc&page=2',
    })
  })
  it.each(['CUSTOMER', 'STAFF', 'ADMIN'] as const)(
    'allows a draft for %s without a purchase',
    async (role) => {
      setup({ ...author, role })
      expect(await screen.findByRole('group', { name: 'Ваша оценка' })).toBeVisible()
      expect(screen.getAllByRole('radio')).toHaveLength(5)
      expect(screen.queryByText(author.email)).not.toBeInTheDocument()
    },
  )
  it('clears the private draft when the current user changes', async () => {
    const { client } = setup(author)
    await userEvent.click(await screen.findByRole('radio', { name: '5 из 5' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Комментарий' }), 'Личный черновик')
    await act(async () => {
      client.setQueryData(currentUserQueryKey, { ...author, id: 2, name: 'Другой автор' })
    })
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''))
    expect(
      screen.getAllByRole('radio').every((radio) => !(radio as HTMLInputElement).checked),
    ).toBe(true)
    expect(screen.queryByDisplayValue('Личный черновик')).not.toBeInTheDocument()
    await act(async () => {
      client.setQueryData(currentUserQueryKey, null)
    })
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
  })
  it('distinguishes an unavailable session check from a guest and retries it', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json(
            { error: { code: 'UNAVAILABLE', message: 'private trace' } },
            { status: 503 },
          ),
        )
        .mockImplementation(async (input: RequestInfo | URL) =>
          Response.json(String(input).endsWith('/reviews/me') ? { review: null } : author),
        ),
    )
    setup(undefined)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось проверить вход для отзыва',
    )
    expect(screen.queryByRole('link', { name: 'Войти для отзыва' })).not.toBeInTheDocument()
    expect(screen.queryByText('private trace')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить вход снова' }))
    expect(await screen.findByRole('textbox', { name: 'Комментарий' })).toBeVisible()
  })

  it('keeps the draft when moving between public review pages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/reviews/me')) return Response.json({ review: null })
        const page = Number(new URL(input.toString()).searchParams.get('page'))
        return Response.json({
          page,
          page_size: 10,
          total: 12,
          items: Array.from({ length: page === 1 ? 10 : 2 }, (_, index) => ({
            id: 12 - (page - 1) * 10 - index,
            rating: 5,
            author_name: 'Другой автор',
            comment: null,
            created_at: '2026-11-12T04:00:00Z',
            updated_at: '2026-11-12T04:00:00Z',
          })),
        })
      }),
    )
    setup(author, true)
    await userEvent.click(await screen.findByRole('radio', { name: '5 из 5' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Комментарий' }), 'Личный черновик')
    await userEvent.click(screen.getByRole('button', { name: 'Предыдущая страница отзывов' }))
    await screen.findByText('Страница 1 из 2')
    expect(await screen.findByRole('textbox', { name: 'Комментарий' })).toHaveValue(
      'Личный черновик',
    )
    expect(screen.getByRole('radio', { name: '5 из 5' })).toBeChecked()
  })
})
