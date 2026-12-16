import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider, useParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { productReviewsKey } from '../../entities/review/queries'
import { ProductReviews } from './ProductReviews'

function reviewPage(total: number, page = 1) {
  const count = Math.min(10, Math.max(0, total - (page - 1) * 10))
  return {
    total,
    page,
    page_size: 10,
    items: Array.from({ length: count }, (_, index) => {
      const id = total - (page - 1) * 10 - index
      return {
        id,
        rating: 4,
        comment: `Комментарий ${id}`,
        author_name: `Автор ${id}`,
        created_at: '2026-11-12T04:00:00Z',
        updated_at: '2026-11-12T06:00:00Z',
      }
    }),
  }
}

function ReviewRoute() {
  const { id } = useParams()
  return <ProductReviews key={id} productId={Number(id)} />
}

function setup(url = '/products/1', state?: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const initial = new URL(url, 'http://localhost')
  const router = createMemoryRouter(
    [
      { path: '/products/:id', element: <ReviewRoute /> },
      { path: '/other', element: <p>Другая страница</p> },
    ],
    { initialEntries: [{ pathname: initial.pathname, search: initial.search, state }] },
  )
  const result = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { client, router, ...result }
}

describe('public product reviews', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        return Response.json(reviewPage(12, Number(url.searchParams.get('page'))))
      }),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('announces loading, then renders authors, individual ratings, dates and the server total', async () => {
    let resolve!: (value: Response) => void
    vi.mocked(fetch).mockReturnValue(
      new Promise((value) => {
        resolve = value
      }),
    )
    setup()
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем отзывы')
    await act(async () => resolve(Response.json(reviewPage(2))))
    const list = await screen.findByRole('list', { name: 'Отзывы о товаре' })
    expect(within(list).getAllByRole('article')).toHaveLength(2)
    expect(within(list).getByRole('heading', { name: 'Автор 2' })).toBeVisible()
    expect(within(list).getAllByRole('img', { name: 'Оценка: 4 из 5' })).toHaveLength(2)
    expect(screen.queryByRole('banner')).not.toBeInTheDocument()
    expect(list.querySelector('time')).toHaveAttribute('dateTime', '2026-11-12T04:00:00Z')
    expect(screen.getByRole('status')).toHaveTextContent('Всего отзывов: 2')
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('shows rating-only reviews and renders HTML/Markdown-like comments as literal text', async () => {
    const page = reviewPage(2)
    const literal = '<script>alert("чай")</script>\n[ссылка](https://example.com) 🍵'
    vi.mocked(fetch).mockResolvedValue(
      Response.json({
        ...page,
        items: [
          { ...page.items[0], comment: literal },
          { ...page.items[1], comment: null },
        ],
      }),
    )
    const { container } = setup()
    const list = await screen.findByRole('list', { name: 'Отзывы о товаре' })
    const articles = within(list).getAllByRole('article')
    expect(articles[0]?.querySelector('.review-card__comment')?.textContent).toBe(literal)
    expect(articles[1]?.querySelector('.review-card__comment')).toBeNull()
    expect(container.querySelector('script, .review-card a')).toBeNull()
  })

  it('paginates by keyboard, keeps other URL parameters, focuses the title and supports browser Back', async () => {
    const catalogState = { catalogUrl: '/catalog?country=JP' }
    const { router } = setup('/products/1?campaign=test', catalogState)
    const user = userEvent.setup()
    await screen.findByText('Комментарий 12')
    expect(screen.getByRole('button', { name: 'Предыдущая страница отзывов' })).toBeDisabled()
    const next = screen.getByRole('button', { name: 'Следующая страница отзывов' })
    next.focus()
    await user.keyboard('{Enter}')
    await screen.findByText('Комментарий 1')
    expect(screen.queryByText('Комментарий 12')).not.toBeInTheDocument()
    expect(router.state.location.search).toBe('?campaign=test&reviews_page=2')
    expect(router.state.location.state).toEqual(catalogState)
    expect(screen.getByText('Страница 2 из 2')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Следующая страница отзывов' })).toBeDisabled()
    expect(screen.getByRole('heading', { name: 'Отзывы' })).toHaveFocus()
    await act(async () => {
      await router.navigate(-1)
    })
    await screen.findByText('Комментарий 12')
    expect(router.state.location.search).toBe('?campaign=test')
  })

  it('shows a safe error and retries the same requested page', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json(
        { error: { code: 'UNAVAILABLE', message: 'private database trace' } },
        { status: 503 },
      ),
    )
    setup('/products/1?reviews_page=2')
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить отзывы')
    expect(screen.queryByText('private database trace')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('Комментарий 1')).toBeVisible()
    expect(vi.mocked(fetch).mock.calls).toHaveLength(2)
    expect(
      vi
        .mocked(fetch)
        .mock.calls.every(([input]) => new URL(input.toString()).searchParams.get('page') === '2'),
    ).toBe(true)
  })

  it('distinguishes an empty list from an unavailable product', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json(reviewPage(0)))
    const { client } = setup()
    expect(await screen.findByRole('heading', { name: 'Отзывов пока нет' })).toBeVisible()
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ error: { code: 'PRODUCT_NOT_FOUND', message: 'internal' } }, { status: 404 }),
    )
    await act(async () => {
      await client.invalidateQueries({ queryKey: productReviewsKey(1) })
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Отзывы недоступны')
    expect(screen.queryByRole('heading', { name: 'Отзывов пока нет' })).not.toBeInTheDocument()
  })

  it('removes cached reviews when a refresh says the product is unavailable', async () => {
    const { client } = setup()
    await screen.findByText('Комментарий 12')
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ error: { code: 'PRODUCT_NOT_FOUND', message: 'internal' } }, { status: 404 }),
    )
    await act(async () => {
      await client.invalidateQueries({ queryKey: productReviewsKey(1) })
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Отзывы недоступны')
    expect(screen.queryByRole('list', { name: 'Отзывы о товаре' })).not.toBeInTheDocument()
  })

  it('returns from a page made empty by deletions without discarding unrelated URL parameters', async () => {
    const { router } = setup('/products/1?campaign=test&reviews_page=3')
    expect(
      await screen.findByRole('heading', { name: 'На этой странице нет отзывов' }),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'К первой странице' }))
    await screen.findByText('Комментарий 12')
    expect(router.state.location.search).toBe('?campaign=test')
  })

  it.each(['-1', '0', '1', '1.5', 'abc', '9007199254740992', '2&reviews_page=3'])(
    'normalizes invalid or redundant page %s to the first page',
    async (page) => {
      const { router } = setup(`/products/1?campaign=test&reviews_page=${page}`)
      await screen.findByText('Комментарий 12')
      await waitFor(() => expect(router.state.location.search).toBe('?campaign=test'))
      const url = new URL(vi.mocked(fetch).mock.calls[0]![0].toString())
      expect(url.searchParams.toString()).toBe('page=1&page_size=10')
    },
  )

  it('cancels an abandoned review request and loads the next product from page one', async () => {
    let oldSignal: AbortSignal | null | undefined
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/products/1/reviews')) {
        oldSignal = init?.signal
        return new Promise((_resolve, reject) =>
          oldSignal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          ),
        )
      }
      return Promise.resolve(Response.json(reviewPage(1)))
    })
    const { router } = setup('/products/1?reviews_page=2')
    await waitFor(() => expect(oldSignal).toBeDefined())
    await act(async () => {
      await router.navigate('/products/2')
    })
    expect(await screen.findByText('Комментарий 1')).toBeVisible()
    expect(oldSignal?.aborted).toBe(true)
    const url = new URL(vi.mocked(fetch).mock.calls.at(-1)![0].toString())
    expect(url.pathname).toBe('/api/v1/products/2/reviews')
    expect(url.searchParams.get('page')).toBe('1')
  })
})
