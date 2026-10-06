import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../../app/router/routes'
import { createFixtureTransport } from '../../shared/api/testing/transport'

const emptyCart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }
const user = (role: 'CUSTOMER' | 'STAFF' | 'ADMIN') => ({
  id: 7,
  name: 'Анна Соколова',
  email: 'anna@example.com',
  role,
})

function setup(path: string, me: () => Promise<Response>) {
  const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
    const pathname = new URL(input.toString()).pathname
    if (pathname.endsWith('/auth/me')) return me()
    if (pathname.endsWith('/cart')) return Promise.resolve(Response.json(emptyCart))
    return Promise.resolve(
      Response.json({ error: { code: 'NOT_IMPLEMENTED', message: 'test' } }, { status: 501 }),
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, fetchMock }
}

describe('protected routes', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })

  afterEach(() => {
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('does not render protected content while access is being checked', async () => {
    setup('/staff', () => new Promise<Response>(() => undefined))
    expect(await screen.findByText('Проверяем доступ…')).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Заказы магазина' })).not.toBeInTheDocument()
  })

  it.each([
    ['CUSTOMER', '/staff', 'Недостаточно прав'],
    ['STAFF', '/staff', 'Заказы магазина'],
    ['STAFF', '/admin', 'Недостаточно прав'],
    ['ADMIN', '/staff', 'Заказы магазина'],
    ['ADMIN', '/admin', 'Управление магазином'],
  ] as const)('applies the %s role to %s', async (role, path, heading) => {
    setup(path, async () => Response.json(user(role)))
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeVisible()
    if (role === 'ADMIN') {
      const navigation = within(screen.getByRole('navigation', { name: 'Основная навигация' }))
      expect(navigation.getByRole('link', { name: 'Сотрудникам' })).toHaveAttribute(
        'href',
        '/staff',
      )
      expect(navigation.getByRole('link', { name: 'Администрирование' })).toHaveAttribute(
        'href',
        '/admin',
      )
    }
  })

  it('shows an expired-session state and preserves the requested page for login', async () => {
    const { router } = setup('/staff?status=ready', async () =>
      Response.json(
        { error: { code: 'SESSION_EXPIRED', message: 'private detail' } },
        { status: 401 },
      ),
    )
    expect(await screen.findByRole('heading', { level: 1, name: 'Сеанс завершен' })).toBeVisible()
    expect(screen.queryByText('private detail')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: 'Войти снова' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Вход' })).toBeVisible()
    expect(screen.getByText('Сеанс завершен. Войдите снова, чтобы продолжить.')).toBeVisible()
    expect(router.state.location.state).toMatchObject({
      returnTo: '/staff?status=ready',
      reason: 'expired',
    })
  })

  it('shows a blocked-account state without exposing the server message', async () => {
    setup('/profile', async () =>
      Response.json(
        { error: { code: 'ACCOUNT_BLOCKED', message: 'private moderation detail' } },
        { status: 403 },
      ),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Доступ к аккаунту ограничен' }),
    ).toBeVisible()
    expect(screen.queryByText('private moderation detail')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Перейти в каталог' })).toHaveAttribute(
      'href',
      '/catalog',
    )
  })

  it('shows a safe forbidden state for a server-side 403', async () => {
    setup('/profile', async () =>
      Response.json(
        { error: { code: 'FORBIDDEN', message: 'private policy detail' } },
        { status: 403 },
      ),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Недостаточно прав' }),
    ).toBeVisible()
    expect(screen.queryByText('private policy detail')).not.toBeInTheDocument()
  })

  it('recovers from an unavailable access check', async () => {
    let failed = true
    setup('/staff', async () =>
      failed
        ? Response.json(
            { error: { code: 'UNAVAILABLE', message: 'private infrastructure detail' } },
            { status: 503 },
          )
        : Response.json(user('STAFF')),
    )
    expect(
      await screen.findByRole('heading', { name: 'Не удалось проверить доступ' }),
    ).toBeVisible()
    expect(screen.queryByText('private infrastructure detail')).not.toBeInTheDocument()
    failed = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказы магазина' })).toBeVisible()
  })

  it('returns to a protected route after login and then applies its role check', async () => {
    const transport = createFixtureTransport()
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init),
        ),
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const router = createMemoryRouter(routes, { initialEntries: ['/staff'] })
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Войдите, чтобы открыть эту страницу.')).toBeVisible()
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Электронная почта'), 'customer@example.com')
    await userEvent.type(main.getByLabelText('Пароль'), 'Midori123')
    await userEvent.click(main.getByRole('button', { name: 'Войти' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/staff'))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Недостаточно прав' }),
    ).toBeVisible()
  })
})
