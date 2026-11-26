import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { fixtureProductDetail, productFixtures } from '../shared/api/testing/products'

function setup(slug: string, state?: unknown) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } },
  })
  const router = createMemoryRouter(routes, {
    initialEntries: [{ pathname: `/products/${slug}`, state }],
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

describe('product page', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/cart'))
          return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
        if (url.pathname.endsWith('/auth/me'))
          return Response.json(
            { error: { code: 'AUTH_REQUIRED', message: 'Требуется вход.' } },
            { status: 401 },
          )
        if (/\/products\/\d+\/reviews$/.test(url.pathname))
          return Response.json({
            items: [],
            total: 0,
            page: Number(url.searchParams.get('page')),
            page_size: 10,
          })
        const slug = url.pathname.split('/').at(-1)!
        const detail = fixtureProductDetail(slug)
        return detail
          ? Response.json(detail)
          : Response.json(
              { error: { code: 'NOT_FOUND', message: 'private detail' } },
              { status: 404 },
            )
      }),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads a direct product URL, shows breadcrumbs, and uses a shared missing-image placeholder', async () => {
    const source = productFixtures[0]!
    const detail = fixtureProductDetail(source.slug)!
    setup(source.slug, { catalogUrl: '/catalog/cleansing?country=JP' })
    expect(await screen.findByRole('heading', { level: 1, name: source.name })).toBeVisible()
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([input]) => input.toString().includes(`/api/v1/products/${source.slug}`)),
    ).toBe(true)
    expect(screen.getByRole('link', { name: /К результатам/ })).toHaveAttribute(
      'href',
      '/catalog/cleansing?country=JP',
    )
    expect(screen.getByRole('link', { name: detail.category.name })).toHaveAttribute(
      'href',
      `/catalog/${detail.category.slug}`,
    )
    const image = screen.getByRole('img', { name: detail.images[0]!.alt })
    expect(image).toHaveAttribute('src', detail.images[0]!.url)
    fireEvent.error(image)
    expect(
      screen.getByRole('img', { name: `Изображение товара «${source.name}» недоступно` }),
    ).toHaveAttribute('src', '/images/product-placeholder.svg')
    expect(screen.queryByRole('button', { name: /Показать изображение/ })).not.toBeInTheDocument()
  })

  it('shows the server aggregate independently of the loaded review page', async () => {
    const source = productFixtures[1]!
    const originalFetch = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (new URL(input.toString()).pathname.endsWith(`/products/${source.slug}`))
        return Promise.resolve(
          Response.json({
            ...fixtureProductDetail(source.slug),
            rating_average: 4.3,
            rating_count: 25,
          }),
        )
      return originalFetch(input, init)
    })
    setup(source.slug)
    const summary = await screen.findByRole('region', { name: source.name })
    expect(
      within(summary).getByRole('img', { name: 'Средняя оценка 4,3 из 5. 25 оценок.' }),
    ).toBeVisible()
    expect(await screen.findByText('Всего отзывов: 0')).toBeVisible()
    expect(within(summary).getByText('25 оценок')).toBeVisible()
  })

  it('shows no rating as an empty state rather than a zero score', async () => {
    const source = productFixtures[1]!
    setup(source.slug)
    const summary = await screen.findByRole('region', { name: source.name })
    expect(within(summary).getByText('Нет оценок')).toBeVisible()
    expect(within(summary).queryByRole('img')).not.toBeInTheDocument()
    expect(within(summary).queryByText(/0,0/)).not.toBeInTheDocument()
  })

  it('shows one sale unit with its price, article, availability, and quantity', async () => {
    const source = productFixtures[1]!
    const detail = fixtureProductDetail(source.slug)!
    setup(source.slug)
    await screen.findByRole('heading', { level: 1, name: source.name })
    expect(screen.queryByRole('group', { name: 'Вариант товара' })).not.toBeInTheDocument()
    const quantity = screen.getByLabelText('Количество')
    await userEvent.click(screen.getByRole('button', { name: 'Увеличить количество' }))
    expect(quantity).toHaveValue(2)
    expect(
      screen.getByLabelText(new RegExp(`Цена ${Number(detail.sku.price).toLocaleString('ru-RU')}`)),
    ).toBeVisible()
    expect(
      within(screen.getByText('Артикул').closest('div')!).getByText(detail.sku.sku),
    ).toBeVisible()
    expect(screen.queryByText('Упаковка')).not.toBeInTheDocument()
    expect(screen.getByText('В наличии')).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Аллергены' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Добавить в корзину' })).toBeEnabled()
    expect(await screen.findByRole('heading', { name: 'Отзывов пока нет' })).toBeVisible()
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([input]) =>
            new URL(input.toString()).pathname === `/api/v1/products/${detail.id}/reviews`,
        ),
    ).toBe(true)
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([input]) =>
            new URL(input.toString()).pathname === `/api/v1/products/${detail.sku.id}/reviews`,
        ),
    ).toBe(false)
  })

  it('shows a placeholder and omits empty optional information from a valid server card', async () => {
    const source = productFixtures[1]!
    const originalFetch = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (new URL(input.toString()).pathname.endsWith(`/products/${source.slug}`))
        return Promise.resolve(
          Response.json({
            ...fixtureProductDetail(source.slug),
            manufacturer: '',
            description: '',
            ingredients: '',
            images: [],
          }),
        )
      return originalFetch(input, init)
    })
    setup(source.slug)
    expect(await screen.findByRole('heading', { level: 1, name: source.name })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Описание' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Состав и материалы' })).not.toBeInTheDocument()
    expect(screen.queryByText('Производитель')).not.toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: `Изображение товара «${source.name}» недоступно` }),
    ).toHaveAttribute('src', '/images/product-placeholder.svg')
  })

  it('limits both quantity buttons and manual input to the available stock', async () => {
    const source = productFixtures[1]!
    const originalFetch = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (new URL(input.toString()).pathname.endsWith(`/products/${source.slug}`)) {
        const detail = fixtureProductDetail(source.slug)!
        return Promise.resolve(
          Response.json({ ...detail, sku: { ...detail.sku, max_quantity: 3 } }),
        )
      }
      return originalFetch(input, init)
    })
    setup(source.slug)
    await screen.findByRole('heading', { level: 1, name: source.name })
    const quantity = screen.getByLabelText('Количество')
    const increase = screen.getByRole('button', { name: 'Увеличить количество' })
    await waitFor(() => expect(increase).toBeEnabled())
    expect(quantity).toHaveAttribute('max', '3')
    await userEvent.click(increase)
    await userEvent.click(increase)
    expect(quantity).toHaveValue(3)
    expect(increase).toBeDisabled()
    fireEvent.change(quantity, { target: { value: '999' } })
    expect(quantity).toHaveValue(3)
    await userEvent.click(screen.getByRole('button', { name: 'Уменьшить количество' }))
    expect(quantity).toHaveValue(2)
    fireEvent.change(quantity, { target: { value: '0' } })
    expect(quantity).toHaveValue(1)
  })

  it('disables quantity for an inactive product', async () => {
    const source = productFixtures[4]!
    setup(source.slug)
    await screen.findByRole('heading', { level: 1, name: source.name })
    expect(screen.getByLabelText('Количество')).toBeDisabled()
    expect(screen.getByText('Товар недоступен')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Добавить в корзину' })).toBeDisabled()
  })

  it('disables quantity for an active product that is out of stock', async () => {
    const source = productFixtures[0]!
    expect(source.active).toBe(true)
    expect(source.available).toBe(false)
    setup(source.slug)
    await screen.findByRole('heading', { level: 1, name: source.name })
    expect(screen.getByLabelText('Количество')).toBeDisabled()
    expect(screen.getByText('Нет в наличии')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Добавить в корзину' })).toBeDisabled()
  })

  it('shows a safe missing-product state for an unknown slug', async () => {
    setup('unknown-product')
    expect(await screen.findByRole('heading', { name: 'Товар не найден' })).toBeVisible()
    expect(screen.queryByText('private detail')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'В каталог' })).toHaveAttribute('href', '/catalog')
  })

  it('rejects an invalid slug without sending a request', async () => {
    setup('Invalid_slug')
    expect(await screen.findByRole('heading', { name: 'Товар не найден' })).toBeVisible()
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([input]) => input.toString().includes('/products/Invalid_slug')),
    ).toBe(false)
  })

  it('announces loading and cancels the request when leaving the product', async () => {
    const source = productFixtures[1]!
    let detailSignal: AbortSignal | null | undefined
    vi.mocked(fetch).mockImplementation((input, init) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/cart'))
        return Promise.resolve(
          Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }),
        )
      if (path.endsWith('/auth/me'))
        return Promise.resolve(Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 }))
      if (path.endsWith(`/products/${source.slug}`)) detailSignal = init?.signal
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      )
    })
    const router = setup(source.slug)
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем товар')
    await waitFor(() => expect(detailSignal).toBeDefined())
    await act(async () => {
      await router.navigate('/')
    })
    expect(detailSignal?.aborted).toBe(true)
  })

  it('shows a safe error and retries the same product', async () => {
    const source = productFixtures[1]!
    let fail = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (new URL(input.toString()).pathname.endsWith('/cart'))
        return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
      return fail
        ? Response.json(
            { error: { code: 'UNAVAILABLE', message: 'private server detail' } },
            { status: 503 },
          )
        : Response.json(fixtureProductDetail(source.slug))
    })
    setup(source.slug)
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить товар')
    expect(screen.queryByText('private server detail')).not.toBeInTheDocument()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: source.name })).toBeVisible()
  })

  it('rejects a missing rating and recovers through the existing retry action', async () => {
    const source = productFixtures[1]!
    let malformed = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (new URL(input.toString()).pathname.endsWith('/cart'))
        return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
      const detail: Record<string, unknown> = { ...fixtureProductDetail(source.slug) }
      if (malformed) delete detail.rating_count
      return Response.json(detail)
    })
    setup(source.slug)
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить товар')
    expect(screen.queryByRole('button', { name: 'Добавить в корзину' })).not.toBeInTheDocument()
    malformed = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: source.name })).toBeVisible()
  })

  it('aborts an obsolete product request and ignores its late response', async () => {
    const oldProduct = productFixtures[1]!
    const currentProduct = productFixtures[2]!
    let oldSignal: AbortSignal | null | undefined
    let finishOld: ((response: Response) => void) | undefined
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/cart'))
        return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
      const slug = url.pathname.split('/').at(-1)!
      if (slug === oldProduct.slug) {
        oldSignal = init?.signal
        return new Promise<Response>((resolve) => {
          finishOld = resolve
        })
      }
      return Response.json(fixtureProductDetail(slug))
    })
    const router = setup(oldProduct.slug)
    await waitFor(() => expect(finishOld).toBeDefined())
    await act(async () => {
      await router.navigate(`/products/${currentProduct.slug}`)
    })
    expect(
      await screen.findByRole('heading', { level: 1, name: currentProduct.name }),
    ).toBeVisible()
    expect(oldSignal?.aborted).toBe(true)
    await act(async () => {
      finishOld?.(Response.json(fixtureProductDetail(oldProduct.slug)))
    })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(currentProduct.name)
    expect(
      screen.queryByRole('heading', { level: 1, name: oldProduct.name }),
    ).not.toBeInTheDocument()
  })
})
