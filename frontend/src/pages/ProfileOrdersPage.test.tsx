import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path: string, transport = createFixtureTransport()) {
  vi.stubGlobal('fetch', vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => transport(input, init)))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}

describe('profile order history', () => {
  beforeEach(() => {
    sessionStorage.clear()
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })

  afterEach(() => {
    sessionStorage.clear()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows owned orders and opens a private detail', async () => {
    const router = setup('/profile/orders')
    expect(await screen.findByRole('heading', { level: 1, name: 'История заказов' })).toBeVisible()
    const history = within(await screen.findByRole('region', { name: 'История заказов' }))
    expect(history.getAllByRole('article')).toHaveLength(2)
    expect(history.getByText('Готов к получению')).toBeVisible()
    expect(history.getByText('Получен')).toBeVisible()
    expect(history.getByText('ЗАКАЗ №102')).toBeVisible()
    expect(history.getByText('ЗАКАЗ №101')).toBeVisible()
    expect(history.getByText(/1\s305,00.*₽/)).toBeVisible()

    await userEvent.click(history.getAllByRole('link', { name: 'Подробнее' })[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ №102' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/profile/orders/102')
    expect(screen.getByText('+7 (914) 123-45-67')).toBeVisible()
    expect(screen.getByText('Позвоните перед выдачей')).toBeVisible()
    expect(screen.getByText('customer@example.com')).toBeVisible()
  })

  it('shows empty and retryable error states', async () => {
    setup('/profile/orders', createFixtureTransport('empty'))
    expect(await screen.findByRole('heading', { name: 'Заказов пока нет' })).toBeVisible()
  })

  it('keeps an unavailable history error safe and retries it', async () => {
    const fixture = createFixtureTransport()
    let fails = true
    setup('/profile/orders', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/me/orders') && fails) return Response.json({ error: { code: 'UNAVAILABLE', message: 'private database detail' } }, { status: 503 })
      return fixture(input, init)
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заказы')
    expect(screen.queryByText('private database detail')).not.toBeInTheDocument()
    fails = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('region', { name: 'История заказов' })).toBeVisible()
  })

  it('uses the same safe not-found state for an unknown or malformed owned order id', async () => {
    const fetchMock = vi.fn()
    const fixture = createFixtureTransport()
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => fixture(input, init))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = createMemoryRouter(routes, { initialEntries: ['/profile/orders/999'] })
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeVisible()
    const detailCalls = () => fetchMock.mock.calls.filter(([input]) => /\/me\/orders\/\d+$/.test(new URL(input.toString()).pathname))
    expect(detailCalls()).toHaveLength(1)
    await router.navigate('/profile/orders/not-an-id')
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeVisible()
    expect(detailCalls()).toHaveLength(1)
  })
})
