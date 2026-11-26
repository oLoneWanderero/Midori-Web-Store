import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../../app/router/routes'
import { categoryFixture } from '../../shared/api/testing/categories'
import {
  filterFixture,
  fixtureProductDetail,
  fixtureProductPage,
} from '../../shared/api/testing/products'

function fixtureResponse(input: RequestInfo | URL) {
  const url = new URL(input.toString())
  const slug = url.pathname.match(/\/products\/([^/]+)$/)?.[1]
  return Response.json(
    url.pathname.endsWith('/cart')
      ? { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }
      : url.pathname.endsWith('/categories')
        ? categoryFixture
        : url.pathname.endsWith('/filters')
          ? filterFixture
          : slug
            ? fixtureProductDetail(slug)
            : fixtureProductPage(url.searchParams),
  )
}
function setup(path = '/catalog') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
const results = () => screen.findByRole('list', { name: 'Результаты поиска' })

describe('catalog search and filters', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => fixtureResponse(input)),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('restores a direct filtered URL and sends all parameters to the API', async () => {
    setup(
      '/catalog/care?brand=aki&country=JP&price_min=100&price_max=2000&in_stock=true&sort=price_desc',
    )
    await screen.findByLabelText('Бренд')
    expect(screen.getByLabelText('Бренд')).toHaveValue('aki')
    expect(screen.getByLabelText('Страна')).toHaveValue('JP')
    expect(screen.getByRole('slider', { name: 'Цена от, ₽' })).toHaveValue('100')
    expect(screen.getByRole('slider', { name: 'Цена до, ₽' })).toHaveValue('2000')
    expect(screen.getByLabelText('Только в наличии')).toBeChecked()
    expect(screen.getByLabelText('Сортировка')).toHaveValue('price_desc')
    const requests = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => new URL(input.toString()))
      .filter((url) => url.pathname.endsWith('/products'))
    expect(requests.at(-1)?.searchParams.get('category')).toBe('care')
    expect(requests.at(-1)?.searchParams.get('brand')).toBe('aki')
    expect(requests.at(-1)?.searchParams.get('in_stock')).toBe('true')
  })

  it('paginates and restores the previous page on browser back', async () => {
    const router = setup()
    expect(within(await results()).getAllByRole('listitem')).toHaveLength(12)
    await userEvent.click(screen.getByRole('link', { name: 'Следующая страница' }))
    await results()
    expect(router.state.location.search).toBe('?page=2')
    expect(screen.getByRole('link', { name: 'Страница 2' })).toHaveAttribute('aria-current', 'page')
    await act(async () => {
      await router.navigate(-1)
    })
    await results()
    expect(screen.getByRole('link', { name: 'Страница 1' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens a product and returns to the same filtered catalog URL', async () => {
    const router = setup('/catalog?brand=aki')
    const list = await results()
    await userEvent.click(within(list).getAllByRole('link', { name: /Открыть товар/ })[0]!)
    expect(router.state.location.pathname).toMatch(/^\/products\//)
    await screen.findByRole('heading', { level: 1 })
    const back = screen.getByRole('link', { name: /К результатам/ })
    expect(back).toHaveAttribute('href', '/catalog?brand=aki')
    await userEvent.click(back)
    await results()
    expect(router.state.location.pathname + router.state.location.search).toBe('/catalog?brand=aki')
  })

  it('searches from the header, keeps filters, resets the page, and restores the query on back', async () => {
    const router = setup('/catalog?brand=aki&page=2')
    await screen.findByLabelText('Бренд')
    await userEvent.type(screen.getByRole('searchbox'), 'Чай{Enter}')
    await results()
    expect(router.state.location.search).toContain('q=')
    expect(router.state.location.search).toContain('brand=aki')
    expect(router.state.location.search).not.toContain('page=')
    expect(
      within(await results())
        .getAllByRole('heading', { level: 3 })
        .every((node) => node.textContent?.includes('Чай')),
    ).toBe(true)
    await act(async () => {
      await router.navigate(-1)
    })
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(router.state.location.search).toBe('?brand=aki&page=2')
  })

  it('applies the selected price range on submit and restores it on browser back', async () => {
    const router = setup('/catalog?page=2')
    await screen.findByLabelText('Цена от, ₽')
    fireEvent.change(screen.getByLabelText('Цена от, ₽'), { target: { value: '900' } })
    fireEvent.change(screen.getByLabelText('Цена до, ₽'), { target: { value: '1500.5' } })
    expect(router.state.location.search).toBe('?page=2')
    await userEvent.selectOptions(screen.getByLabelText('Бренд'), 'mori')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await results()
    expect(router.state.location.search).toContain('price_min=900.00')
    expect(router.state.location.search).toContain('price_max=1500.50')
    expect(router.state.location.search).not.toContain('page=')
    await act(async () => {
      await router.navigate(-1)
    })
    expect(screen.getByLabelText('Цена от, ₽')).toHaveValue('180')
    expect(screen.getByLabelText('Цена до, ₽')).toHaveValue('2355')
    expect(screen.getByLabelText('Бренд')).toHaveValue('')
  })

  it('changes sorting without losing filters and clears unsubmitted filter drafts', async () => {
    const router = setup('/catalog?country=JP&page=2')
    await screen.findByLabelText('Страна')
    await userEvent.selectOptions(screen.getByLabelText('Сортировка'), 'price_desc')
    await results()
    expect(router.state.location.search).toBe('?country=JP&sort=price_desc')
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    fireEvent.change(screen.getByLabelText('Цена от, ₽'), { target: { value: '999' } })
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(screen.getByLabelText('Цена от, ₽')).toHaveValue('180')
    expect(router.state.location.search).toBe('?sort=price_desc')
  })

  it('shows an empty result and recovers by resetting conditions', async () => {
    const router = setup('/catalog?q=несуществующийтовар')
    expect(await screen.findByRole('heading', { name: 'Ничего не найдено' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить условия' }))
    await results()
    expect(router.state.location.search).toBe('')
  })

  it('handles a page beyond the result range without discarding filters', async () => {
    const router = setup('/catalog?brand=aki&page=100')
    await screen.findByRole('heading', { name: 'Такой страницы нет' })
    await userEvent.click(screen.getByRole('link', { name: 'На первую страницу' }))
    await results()
    expect(router.state.location.search).toBe('?brand=aki')
  })

  it('applies a minimum rating on submit and clears it through the existing reset action', async () => {
    const router = setup('/catalog?page=2')
    const rating = await screen.findByRole('combobox', { name: 'Минимальный рейтинг' })
    await userEvent.selectOptions(rating, '4.5')
    expect(router.state.location.search).toBe('?page=2')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await screen.findByRole('heading', { name: 'Ничего не найдено' })
    expect(router.state.location.search).toBe('?rating_min=4.5')
    const requests = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => new URL(input.toString()))
      .filter((url) => url.pathname.endsWith('/products'))
    expect(requests.at(-1)?.searchParams.get('rating_min')).toBe('4.5')
    expect(requests.at(-1)?.searchParams.get('page')).toBe('1')
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('4.5')
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    await results()
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('')
    expect(router.state.location.search).toBe('')
  })

  it.each(['rating_desc', 'rating_asc'])(
    'sends the selected rating sort through the current catalog request: %s',
    async (sort) => {
      const router = setup('/catalog?country=JP&page=2')
      await screen.findByLabelText('Минимальный рейтинг')
      await userEvent.selectOptions(screen.getByLabelText('Минимальный рейтинг'), '4.5')
      await userEvent.selectOptions(screen.getByLabelText('Сортировка'), sort)
      await results()
      expect(screen.getByLabelText('Сортировка')).toHaveValue(sort)
      expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('')
      expect(router.state.location.search).toBe(`?country=JP&sort=${sort}`)
      const requests = vi
        .mocked(fetch)
        .mock.calls.map(([input]) => new URL(input.toString()))
        .filter((url) => url.pathname.endsWith('/products'))
      expect(requests.at(-1)?.searchParams.get('sort')).toBe(sort)
      expect(requests.at(-1)?.searchParams.get('country')).toBe('JP')
    },
  )

  it('retries a failed product request without losing parameters', async () => {
    let fail = true
    vi.mocked(fetch).mockImplementation(async (input) =>
      new URL(input.toString()).pathname.endsWith('/products') && fail
        ? Response.json({}, { status: 503 })
        : fixtureResponse(input),
    )
    const router = setup('/catalog?country=JP')
    await screen.findByRole('heading', { name: 'Не удалось загрузить товары' })
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await results()
    expect(router.state.location.search).toBe('?country=JP')
  })

  it('shows a load error for an invalid rating and retries without losing filters', async () => {
    let malformed = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString())
      if (!url.pathname.endsWith('/products')) return fixtureResponse(input)
      const page = fixtureProductPage(url.searchParams)
      return Response.json({
        ...page,
        items: page.items.map((item) =>
          malformed ? { ...item, rating_average: 'private-invalid-rating', rating_count: 1 } : item,
        ),
      })
    })
    const router = setup('/catalog?country=JP')
    await screen.findByRole('heading', { name: 'Не удалось загрузить товары' })
    expect(screen.queryByRole('list', { name: 'Результаты поиска' })).not.toBeInTheDocument()
    expect(screen.queryByText('private-invalid-rating')).not.toBeInTheDocument()
    malformed = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await results()
    expect(router.state.location.search).toBe('?country=JP')
  })

  it('keeps products available while filter options fail and retries them independently', async () => {
    let failFilters = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/filters') && failFilters)
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private filter detail' } },
          { status: 503 },
        )
      return fixtureResponse(input)
    })
    setup('/catalog?country=JP')
    expect(
      await screen.findByRole('heading', { name: 'Не удалось загрузить фильтры' }),
    ).toBeVisible()
    expect(screen.queryByText('private filter detail')).not.toBeInTheDocument()
    expect(await results()).toBeVisible()
    failFilters = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByLabelText('Страна')).toHaveValue('JP')
  })

  it('aborts obsolete queries and never displays their late result', async () => {
    let oldSignal: AbortSignal | null | undefined
    let finishOld: ((response: Response) => void) | undefined
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/products') && url.searchParams.get('q') === 'Старый') {
        oldSignal = init?.signal
        return new Promise<Response>((resolve) => {
          finishOld = resolve
        })
      }
      return fixtureResponse(input)
    })
    const router = setup('/catalog?q=Старый')
    await waitFor(() => expect(finishOld).toBeDefined())
    await act(async () => {
      await router.navigate('/catalog?q=Чай')
    })
    await results()
    expect(oldSignal?.aborted).toBe(true)
    await act(async () => {
      finishOld?.(Response.json({ ...fixtureProductPage(new URLSearchParams()), items: [] }))
    })
    expect(
      within(await results())
        .getAllByRole('heading', { level: 3 })
        .every((node) => node.textContent?.includes('Чай')),
    ).toBe(true)
  })
})
