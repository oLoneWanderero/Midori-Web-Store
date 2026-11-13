import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../../app/router/routes'
import { categoryFixture } from '../../shared/api/testing/categories'
import {
  fixtureProductDetail,
  fixtureProductPage,
  productFixtures,
} from '../../shared/api/testing/products'

const source = Array.from({ length: 30 }, (_, index) => ({
  ...productFixtures[0]!,
  id: index + 1,
  slug: String(index + 1),
  name: `Пенка ${String(index + 1).padStart(2, '0')}`,
  brand: 'Aki',
  brand_slug: 'aki',
  country: 'Япония',
  country_code: 'JP',
  category: 'cleansing',
  price: (101 + index).toFixed(2),
  available: true,
  active: true,
}))
const rating = (id: number) => ({
  rating_average: id <= 12 ? 3 : id <= 24 ? 4.5 : id <= 26 ? 5 : null,
  rating_count: id <= 12 ? 1 : id <= 24 ? 2 : id <= 26 ? 1 : 0,
})
const conditions = new URLSearchParams({
  q: 'Пенка',
  brand: 'aki',
  country: 'JP',
  price_min: '100.00',
  price_max: '200.00',
  rating_min: '4.5',
  in_stock: 'true',
  sort: 'rating_desc',
})
const firstPage = [25, 26, ...Array.from({ length: 10 }, (_, index) => index + 13)]
const secondPage = [23, 24]

function path(page = 1) {
  const search = new URLSearchParams(conditions)
  if (page > 1) search.set('page', String(page))
  return `/catalog/care?${search}`
}
function productPage(search: URLSearchParams) {
  return fixtureProductPage(search, false, source, categoryFixture.items, rating)
}
function response(input: RequestInfo | URL): Response {
  const url = new URL(input.toString())
  if (url.pathname.endsWith('/cart'))
    return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
  if (url.pathname.endsWith('/auth/me'))
    return Response.json(
      { error: { code: 'AUTH_REQUIRED', message: 'Требуется вход.' } },
      { status: 401 },
    )
  if (url.pathname.endsWith('/categories')) return Response.json(categoryFixture)
  if (url.pathname.endsWith('/filters'))
    return Response.json({
      brands: [{ value: 'aki', label: 'Aki' }],
      countries: [{ value: 'JP', label: 'Япония' }],
      price_range: { min: '101.00', max: '130.00' },
    })
  const reviews = url.pathname.match(/\/products\/(\d+)\/reviews$/)
  if (reviews) {
    const id = Number(reviews[1])
    const count = rating(id).rating_count
    const page = Number(url.searchParams.get('page') ?? 1)
    const size = Number(url.searchParams.get('page_size') ?? 10)
    const items = Array.from({ length: count }, (_, index) => ({
      id: id * 10 + index + 1,
      rating: count === 2 ? index + 4 : rating(id).rating_average,
      comment: null,
      author_name: `Покупатель ${index + 1}`,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    }))
    return Response.json({
      items: items.slice((page - 1) * size, page * size),
      total: count,
      page,
      page_size: size,
    })
  }
  const detail = url.pathname.match(/\/products\/(\d+)$/)
  if (detail)
    return Response.json(
      fixtureProductDetail(detail[1]!, source, categoryFixture.items, undefined, rating),
    )
  if (url.pathname.endsWith('/products')) return Response.json(productPage(url.searchParams))
  throw new Error(`Unexpected test request: ${url.pathname}`)
}
const clients: QueryClient[] = []
function setup(location = path(2), previous?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  })
  clients.push(client)
  const router = createMemoryRouter(routes, {
    initialEntries: previous ? [previous, location] : [location],
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { client, router }
}
function visibleIds() {
  return within(screen.getByRole('list', { name: 'Результаты поиска' }))
    .getAllByRole('link')
    .map((link) => Number(link.getAttribute('href')!.split('/').at(-1)))
}
async function ready(ids: number[]) {
  await screen.findByLabelText('Минимальный рейтинг')
  await waitFor(() => expect(visibleIds()).toEqual(ids))
}
function expectConditions(search: string, changed: Record<string, string> = {}) {
  const params = new URLSearchParams(search)
  for (const [key, value] of Object.entries({ ...Object.fromEntries(conditions), ...changed }))
    expect(params.get(key), key).toBe(value)
}
function requests() {
  return vi
    .mocked(fetch)
    .mock.calls.map(([input]) => new URL(input.toString()))
    .filter((url) => url.pathname.endsWith('/products'))
}

describe('rating URL, navigation and query lifetime', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => response(input)),
    )
  })
  afterEach(() => {
    cleanup()
    for (const client of clients) client.clear()
    clients.length = 0
    vi.unstubAllGlobals()
  })

  it('loads and reloads a direct page with every filter and a rating sort', async () => {
    const { router, client } = setup()
    await ready(secondPage)
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('4.5')
    expect(screen.getByLabelText('Сортировка')).toHaveValue('rating_desc')
    expect(screen.getByLabelText('Бренд')).toHaveValue('aki')
    expect(screen.getByLabelText('Страна')).toHaveValue('JP')
    expect(screen.getByLabelText('Только в наличии')).toBeChecked()
    expect(screen.getByLabelText('Цена от, ₽')).toHaveValue('100')
    expect(screen.getByLabelText('Цена до, ₽')).toHaveValue('200')
    expect(screen.getByRole('link', { name: 'Страница 2' })).toHaveAttribute('aria-current', 'page')
    expectConditions(requests().at(-1)!.search, { category: 'care', page: '2', page_size: '12' })
    const location = router.state.location.pathname + router.state.location.search
    cleanup()
    client.clear()
    setup(location)
    await ready(secondPage)
    expectConditions(requests().at(-1)!.search, { category: 'care', page: '2', page_size: '12' })
  })

  it('preserves conditions across pagination, back and forward without mixing cached pages', async () => {
    const { router, client } = setup(path())
    await ready(firstPage)
    await userEvent.click(screen.getByRole('link', { name: 'Следующая страница' }))
    await ready(secondPage)
    expectConditions(router.state.location.search, { page: '2' })
    const count = requests().length
    await act(async () => {
      await router.navigate(-1)
    })
    await ready(firstPage)
    expectConditions(router.state.location.search)
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(false)
    await act(async () => {
      await router.navigate(1)
    })
    await ready(secondPage)
    expect(requests()).toHaveLength(count)
    expect(client.getQueryCache().findAll({ queryKey: ['catalog', 'products'] })).toHaveLength(2)
  })

  it('resets the page on minimum or sort changes and restores controls and cached results on back', async () => {
    const { router, client } = setup()
    await ready(secondPage)
    await userEvent.selectOptions(screen.getByLabelText('Минимальный рейтинг'), '3')
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe('2')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await ready(firstPage)
    expectConditions(router.state.location.search, { rating_min: '3' })
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(false)
    expect(screen.getByText('Найдено: 26')).toBeVisible()
    await act(async () => {
      await router.navigate(-1)
    })
    await ready(secondPage)
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('4.5')
    expect(screen.getByLabelText('Цена от, ₽')).toHaveValue('100')
    await userEvent.selectOptions(screen.getByLabelText('Сортировка'), 'rating_asc')
    await ready(Array.from({ length: 12 }, (_, index) => index + 13))
    expectConditions(router.state.location.search, { sort: 'rating_asc' })
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(false)
    await act(async () => {
      await router.navigate(-1)
    })
    await ready(secondPage)
    expect(screen.getByLabelText('Сортировка')).toHaveValue('rating_desc')
    expect(client.getQueryCache().findAll({ queryKey: ['catalog', 'products'] })).toHaveLength(3)
  })

  it('keeps the rating through header search, category navigation and the product return link', async () => {
    const { router } = setup()
    await ready(secondPage)
    await userEvent.clear(screen.getByRole('searchbox'))
    await userEvent.type(screen.getByRole('searchbox'), 'Пенка 2{Enter}')
    const ids = [25, 26, 20, 21, 22, 23, 24]
    await ready(ids)
    expectConditions(router.state.location.search, { q: 'Пенка 2' })
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(false)
    const sidebar = within(screen.getByRole('complementary'))
    await userEvent.click(sidebar.getByRole('button', { name: 'Подкатегории: Уход за лицом' }))
    await userEvent.click(sidebar.getByRole('link', { name: 'Очищение' }))
    await ready(ids)
    expect(router.state.location.pathname).toBe('/catalog/cleansing')
    expectConditions(requests().at(-1)!.search, { q: 'Пенка 2', category: 'cleansing' })
    const location = router.state.location.pathname + router.state.location.search
    await userEvent.click(screen.getByRole('link', { name: 'Открыть товар «Пенка 25»' }))
    await screen.findByRole('heading', { level: 1, name: 'Пенка 25' })
    const back = screen.getByRole('link', { name: /К результатам/ })
    expect(back).toHaveAttribute('href', location)
    await userEvent.click(back)
    await ready(ids)
    expect(router.state.location.pathname + router.state.location.search).toBe(location)
  })

  it('replaces an ambiguous URL rather than adding a history entry or sending duplicated values', async () => {
    const { router } = setup(
      '/catalog?rating_min=4.5&rating_min=1&sort=rating_desc&sort=rating_asc&debug=1',
      '/pickup',
    )
    await ready(Array.from({ length: 12 }, (_, index) => index + 1))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('')
    expect(screen.getByLabelText('Сортировка')).toHaveValue('name_asc')
    for (const request of requests()) {
      expect(request.searchParams.has('rating_min')).toBe(false)
      expect(request.searchParams.getAll('sort')).toEqual(['name_asc'])
      expect(request.searchParams.has('debug')).toBe(false)
    }
    await act(async () => {
      await router.navigate(-1)
    })
    expect(router.state.location.pathname).toBe('/pickup')
    await act(async () => {
      await router.navigate(1)
    })
    await ready(Array.from({ length: 12 }, (_, index) => index + 1))
    expect(router.state.location.search).toBe('')
  })

  it('aborts an obsolete rating request and ignores its late response', async () => {
    let finishOld: ((response: Response) => void) | undefined
    let oldSignal: AbortSignal | null | undefined
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/products') && url.searchParams.get('rating_min') === '4.5') {
        oldSignal = init?.signal
        return new Promise<Response>((resolve) => {
          finishOld = resolve
        })
      }
      return Promise.resolve(response(input))
    })
    const { router } = setup()
    await waitFor(() => expect(finishOld).toBeDefined())
    const next = new URLSearchParams(conditions)
    next.set('rating_min', '5')
    next.set('sort', 'rating_asc')
    await act(async () => {
      await router.navigate(`/catalog/care?${next}`)
    })
    await ready([25, 26])
    expect(oldSignal?.aborted).toBe(true)
    const previous = new URLSearchParams(conditions)
    previous.set('category', 'care')
    previous.set('page', '2')
    previous.set('page_size', '12')
    await act(async () => {
      finishOld?.(Response.json(productPage(previous)))
    })
    expect(visibleIds()).toEqual([25, 26])
    expect(screen.getByText('Найдено: 2')).toBeVisible()
  })
})
