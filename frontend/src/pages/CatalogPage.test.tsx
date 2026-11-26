import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { categoryFixture } from '../shared/api/testing/categories'
import { filterFixture, fixtureProductPage } from '../shared/api/testing/products'

function renderCatalog(path = '/catalog') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

describe('catalog navigation', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        return Promise.resolve(
          Response.json(
            url.pathname.endsWith('/cart')
              ? { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }
              : url.pathname.endsWith('/categories')
                ? categoryFixture
                : url.pathname.endsWith('/filters')
                  ? filterFixture
                  : fixtureProductPage(url.searchParams),
          ),
        )
      }),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads through the API client and navigates down and back through ancestors', async () => {
    const router = renderCatalog('/catalog/cleansing')
    expect(await screen.findByRole('heading', { level: 1, name: 'Очищение' })).toBeVisible()
    const fetchCall = vi
      .mocked(fetch)
      .mock.calls.find(([input]) => input.toString().endsWith('/categories'))
    expect(fetchCall?.[0].toString()).toContain('/api/v1/categories')
    expect(fetchCall?.[1]).toMatchObject({
      credentials: 'include',
      method: 'GET',
      signal: expect.any(AbortSignal),
    })
    const crumbs = within(screen.getByRole('navigation', { name: 'Хлебные крошки' }))
    const nav = within(screen.getByRole('navigation', { name: 'Категории каталога' }))
    expect(nav.getByRole('link', { name: 'Очищение' })).toBeVisible()
    expect(nav.getByRole('button', { name: 'Подкатегории: Уход и красота' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(crumbs.getByText('Очищение')).toHaveAttribute('aria-current', 'page')
    await userEvent.click(crumbs.getByRole('link', { name: 'Уход за лицом' }))
    expect(router.state.location.pathname).toBe('/catalog/face')
    expect(screen.getByRole('main')).toHaveFocus()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Уход за лицом')
    await userEvent.click(nav.getByRole('button', { name: 'Подкатегории: Уход и красота' }))
    expect(nav.queryByRole('link', { name: 'Очищение' })).not.toBeInTheDocument()
    await act(async () => {
      await router.navigate(-1)
    })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Очищение')
    expect(nav.getByRole('link', { name: 'Очищение' })).toHaveAttribute('aria-current', 'page')
    expect(
      vi.mocked(fetch).mock.calls.filter(([input]) => input.toString().endsWith('/categories')),
    ).toHaveLength(1)
  })

  it('marks the selected category in the category navigation', async () => {
    renderCatalog('/catalog/care')
    await screen.findByRole('heading', { level: 1, name: 'Уход и красота' })
    const nav = within(screen.getByRole('navigation', { name: 'Категории каталога' }))
    expect(nav.getByRole('link', { name: 'Уход и красота' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(screen.queryByRole('heading', { name: 'Подкатегории' })).not.toBeInTheDocument()
    expect(nav.getByRole('link', { name: 'Уход за лицом' })).toBeVisible()
  })

  it('expands categories without navigating and keeps parent links with the current filters', async () => {
    const router = renderCatalog('/catalog?brand=aki&sort=price_desc&page=2')
    const nav = within(await screen.findByRole('navigation', { name: 'Категории каталога' }))
    const toggle = nav.getByRole('button', { name: 'Подкатегории: Уход и красота' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(nav.queryByRole('link', { name: 'Уход за лицом' })).not.toBeInTheDocument()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(nav.getByRole('link', { name: 'Уход за лицом' })).toBeVisible()
    expect(router.state.location.search).toBe('?brand=aki&sort=price_desc&page=2')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const parent = nav.getByRole('link', { name: 'Уход и красота' })
    expect(parent).toHaveAttribute('href', '/catalog/care?brand=aki&sort=price_desc')
    await userEvent.click(parent)
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/catalog/care?brand=aki&sort=price_desc',
    )
    expect(nav.getByRole('link', { name: 'Уход за лицом' })).toBeVisible()
    expect(
      nav.queryByRole('button', { name: 'Подкатегории: Уход за телом' }),
    ).not.toBeInTheDocument()
  })

  it('supports keyboard expansion in the category drawer and closes it only on navigation', async () => {
    renderCatalog()
    await screen.findByRole('navigation', { name: 'Категории каталога' })
    await userEvent.click(screen.getByRole('button', { name: 'Категории' }))
    const drawer = screen.getByRole('dialog', { name: 'Категории' })
    const nav = within(drawer)
    const toggle = nav.getByRole('button', { name: 'Подкатегории: Уход и красота' })
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(drawer).toBeVisible()
    await userEvent.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(nav.getByRole('link', { name: 'Уход и красота' }))
    expect(screen.queryByRole('dialog', { name: 'Категории' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Уход и красота' })).toBeVisible()
  })

  it('shows a missing category only after receiving a valid category list', async () => {
    renderCatalog('/catalog/unknown')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Категория не найдена' }),
    ).toBeVisible()
    for (const link of screen.getAllByRole('link', { name: 'Все разделы' }))
      expect(link).toHaveAttribute('href', '/catalog')
  })

  it('shows an empty category list without claiming that products are absent', async () => {
    vi.mocked(fetch).mockImplementation(async (input) =>
      new URL(input.toString()).pathname.endsWith('/cart')
        ? Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
        : Response.json({ items: [] }),
    )
    renderCatalog()
    expect(await screen.findByRole('heading', { name: 'В каталоге нет разделов' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: /товаров нет/i })).not.toBeInTheDocument()
  })

  it('shows an error rather than a missing category and supports retry', async () => {
    let failCategories = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/cart'))
        return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
      if (url.pathname.endsWith('/categories') && failCategories) {
        failCategories = false
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private server detail' } },
          { status: 503 },
        )
      }
      return Response.json(
        url.pathname.endsWith('/categories')
          ? categoryFixture
          : url.pathname.endsWith('/filters')
            ? filterFixture
            : fixtureProductPage(url.searchParams),
      )
    })
    renderCatalog('/catalog/care')
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить каталог')
    expect(screen.queryByText('private server detail')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Категория не найдена' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Уход и красота' })).toBeVisible()
  })

  it('announces loading and cancels the request when leaving the catalog', async () => {
    let categorySignal: AbortSignal | null | undefined
    vi.mocked(fetch).mockImplementation((input, init) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/cart'))
        return Promise.resolve(
          Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }),
        )
      if (path.endsWith('/auth/me'))
        return Promise.resolve(Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 }))
      if (path.endsWith('/categories')) categorySignal = init?.signal
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      )
    })
    const router = renderCatalog()
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем категории')
    await act(async () => {
      await router.navigate('/')
    })
    expect(categorySignal?.aborted).toBe(true)
  })
})
