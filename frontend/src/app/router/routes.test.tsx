import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppProviders } from '../providers/AppProviders'
import { routes } from './routes'

describe('application routes', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }),
        ),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('links to the cart without showing a fake zero count', () => {
    const router = createMemoryRouter(routes)
    render(
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>,
    )
    const header = within(screen.getByRole('banner'))
    expect(header.getByRole('link', { name: 'Каталог' })).toHaveAttribute('href', '/catalog')
    expect(header.getByRole('link', { name: 'Профиль' })).toHaveAttribute('href', '/login')
    expect(header.getByRole('link', { name: 'Корзина' })).toHaveAttribute('href', '/cart')
    expect(header.getByRole('searchbox')).toBeEnabled()
    expect(header.getByRole('link', { name: 'Корзина' })).not.toHaveTextContent('0')
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getByRole('contentinfo')).toBeInTheDocument()
  })

  it('opens pickup information and focuses the new page content', async () => {
    const router = createMemoryRouter(routes)
    render(
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>,
    )
    const navigation = within(screen.getByRole('navigation', { name: 'Основная навигация' }))
    await userEvent.click(navigation.getByRole('link', { name: 'Как получить заказ' }))
    expect(router.state.location.pathname).toBe('/pickup')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Как получить заказ' }),
    ).toBeVisible()
    expect(screen.getByRole('main')).toHaveFocus()
    expect(
      within(screen.getByRole('main')).getByText(/Оплачивать онлайн не нужно/),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole('navigation', { name: 'Основная навигация' })).getByRole('link', {
        name: 'Как получить заказ',
      }),
    ).toHaveAttribute('aria-current', 'page')
  })
  it('opens the full catalog from the home page while API requests are pending', async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => undefined))
    const router = createMemoryRouter(routes, { initialEntries: ['/?rating_min=4&page=2'] })
    render(
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>,
    )
    const main = within(screen.getByRole('main'))
    expect(main.getByRole('heading', { level: 1 })).toHaveTextContent('Ближе к Азии.')
    const link = main.getByRole('link', { name: 'Перейти в каталог' })
    expect(link).toBeVisible()
    expect(link).toHaveAttribute('href', '/catalog')

    link.focus()
    await userEvent.keyboard('{Enter}')
    expect(router.state.location).toMatchObject({ pathname: '/catalog', search: '' })
    expect(await main.findByRole('heading', { level: 1, name: 'Каталог' })).toBeVisible()
  })

  it('shows 404 and returns home through client navigation', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/missing/nested'] })
    render(
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>,
    )
    expect(await screen.findByRole('heading', { name: 'Страница не найдена' })).toBeVisible()
    await userEvent.click(screen.getByRole('link', { name: 'На главную' }))
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Ближе к Азии.')
    expect(router.state.location.pathname).toBe('/')
  })

  it('contains unexpected rendering errors without exposing their details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    function BrokenPage(): never {
      throw new Error('private internal detail')
    }
    const root = routes[0]
    if (!root) throw new Error('Root route missing')
    const router = createMemoryRouter([
      { errorElement: root.errorElement, children: [{ path: '/', element: <BrokenPage /> }] },
    ])
    render(
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось открыть страницу')
    expect(screen.queryByText('private internal detail')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/')
  })
})
