import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { cartQueryKey } from '../entities/cart/model'
import { createFixtureTransport } from '../shared/api/testing/transport'
import { privateQueryKey } from '../shared/api/query-scopes'
import { checkoutAttemptStorageKey } from '../shared/lib/checkout-attempt-storage'

function setup(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  const router = createMemoryRouter(routes, { initialEntries: ['/profile'] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

describe('profile page', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })

  afterEach(() => {
    sessionStorage.clear()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('redirects a guest to login and keeps checkout without an account available', async () => {
    const transport = createFixtureTransport()
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init),
        ),
    )
    const router = setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByRole('heading', { level: 1, name: 'Вход' })).toBeVisible()
    expect(main.getByText('Войдите, чтобы открыть эту страницу.')).toBeVisible()
    expect(main.getByRole('link', { name: 'Продолжить без аккаунта' })).toHaveAttribute(
      'href',
      '/catalog',
    )
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.state).toMatchObject({ returnTo: '/profile', reason: 'required' })
  })

  it('restores the current user and points the header to the profile', async () => {
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init),
        ),
    )
    setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByRole('heading', { level: 1, name: 'Профиль' })).toBeVisible()
    expect(main.getByText('Анна Соколова')).toBeVisible()
    expect(main.getByText('customer@example.com')).toBeVisible()
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Профиль' }),
    ).toHaveAttribute('href', '/profile')
  })

  it('keeps a staff profile editable without showing customer order history', async () => {
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init),
        ),
    )
    setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByText('staff@example.com')).toBeVisible()
    expect(main.queryByRole('link', { name: 'История заказов' })).not.toBeInTheDocument()
    await userEvent.click(main.getByRole('button', { name: 'Изменить' }))
    await userEvent.clear(main.getByLabelText('Имя'))
    await userEvent.type(main.getByLabelText('Имя'), 'Ирина Новая')
    await userEvent.click(main.getByRole('button', { name: 'Сохранить' }))
    expect(await main.findByText('Ирина Новая')).toBeVisible()
  })

  it('edits profile contacts and updates the current-user cache', async () => {
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => transport(input, init))
    vi.stubGlobal('fetch', fetchMock)
    setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByText('customer@example.com')).toBeVisible()
    await userEvent.click(main.getByRole('button', { name: 'Изменить' }))
    await userEvent.clear(main.getByLabelText('Имя'))
    await userEvent.type(main.getByLabelText('Имя'), 'Анна Новая')
    await userEvent.clear(main.getByLabelText('Электронная почта'))
    await userEvent.type(main.getByLabelText('Электронная почта'), 'ANNA.NEW@EXAMPLE.COM')
    await userEvent.click(main.getByRole('button', { name: 'Сохранить' }))

    expect(await main.findByRole('status')).toHaveTextContent('Данные профиля обновлены.')
    expect(main.getByText('Анна Новая')).toBeVisible()
    expect(main.getByText('anna.new@example.com')).toBeVisible()
    const call = fetchMock.mock.calls.find(
      ([input]) =>
        new URL(input.toString()).pathname.endsWith('/me') &&
        !new URL(input.toString()).pathname.endsWith('/auth/me'),
    )
    expect(call?.[1]?.method).toBe('PATCH')
    expect(JSON.parse(call?.[1]?.body as string)).toEqual({
      name: 'Анна Новая',
      email: 'anna.new@example.com',
    })
  })

  it('keeps profile validation and server errors safe', async () => {
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init),
        ),
    )
    setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByText('customer@example.com')).toBeVisible()
    await userEvent.click(main.getByRole('button', { name: 'Изменить' }))
    await userEvent.clear(main.getByLabelText('Имя'))
    await userEvent.type(main.getByLabelText('Имя'), 'А')
    await userEvent.clear(main.getByLabelText('Электронная почта'))
    await userEvent.type(main.getByLabelText('Электронная почта'), 'invalid')
    await userEvent.click(main.getByRole('button', { name: 'Сохранить' }))
    expect(main.getByText('Введите имя длиной не менее 2 символов.')).toBeVisible()
    expect(main.getByText('Введите корректную электронную почту.')).toBeVisible()

    await userEvent.clear(main.getByLabelText('Имя'))
    await userEvent.type(main.getByLabelText('Имя'), 'Анна Соколова')
    await userEvent.clear(main.getByLabelText('Электронная почта'))
    await userEvent.type(main.getByLabelText('Электронная почта'), 'used@example.com')
    await userEvent.click(main.getByRole('button', { name: 'Сохранить' }))
    expect(await main.findByText('Аккаунт с такой почтой уже существует.')).toBeVisible()
    expect(screen.queryByText('Проверьте контактные данные.')).not.toBeInTheDocument()
  })

  it.each([
    ['Выйти', '/auth/logout'],
    ['Выйти на всех устройствах', '/auth/logout-all'],
  ])('ends the session through “%s” and removes private data', async (buttonName, endpoint) => {
    sessionStorage.setItem(checkoutAttemptStorageKey, '{"pending":true}')
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => transport(input, init))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const router = setup(client)

    const main = within(await screen.findByRole('main'))
    expect(await main.findByText('customer@example.com')).toBeVisible()
    client.setQueryData([...privateQueryKey, 'orders'], { owner: 'customer@example.com' })
    client.setQueryData(['catalog', 'categories'], { public: true })
    client.setQueryData(cartQueryKey, {
      items: [
        {
          sku_id: 21,
          product_slug: 'facial-cleansing-gel-mori-2',
          name: 'Гель для умывания Mori',
          image_url: null,
          quantity: 2,
          unit_price: '255.00',
          line_total: '510.00',
          available: true,
        },
      ],
      total_quantity: 2,
      total: '510.00',
      currency: 'RUB',
    })
    await userEvent.click(main.getByRole('button', { name: buttonName }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Вход' })).toBeVisible()
    expect(screen.getByText('Вы вышли из аккаунта.')).toBeVisible()
    expect(screen.queryByText('customer@example.com')).not.toBeInTheDocument()
    expect(document.cookie).not.toContain('fixture_session=customer')
    expect(document.cookie).toContain('csrf_token=fixture-csrf-token-rotated')
    expect(client.getQueryData([...privateQueryKey, 'orders'])).toBeUndefined()
    expect(client.getQueryData(['catalog', 'categories'])).toEqual({ public: true })
    await waitFor(() =>
      expect(client.getQueryData(cartQueryKey)).toMatchObject({
        items: [],
        total_quantity: 0,
        total: '0.00',
      }),
    )
    const call = fetchMock.mock.calls.find(([input]) => input.toString().endsWith(endpoint))
    expect(new Headers(call?.[1]?.headers).get('X-CSRF-Token')).toBe('fixture-csrf-token')
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Профиль' }),
    ).toHaveAttribute('href', '/login')
    expect(sessionStorage.getItem(checkoutAttemptStorageKey)).toBeNull()
  })

  it('reconciles the account after a logout response is lost', async () => {
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    let loseResponse = true
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await transport(input, init)
        if (input.toString().endsWith('/auth/logout') && loseResponse) {
          loseResponse = false
          throw new TypeError('Connection lost after request')
        }
        return response
      }),
    )
    const router = setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByText('customer@example.com')).toBeVisible()
    await userEvent.click(main.getByRole('button', { name: 'Выйти' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Вход' })).toBeVisible()
    expect(screen.queryByText('customer@example.com')).not.toBeInTheDocument()
  })

  it('warns when the guest cart cannot be loaded after a confirmed logout', async () => {
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    const transport = createFixtureTransport()
    let loggedOut = false
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = input.toString()
        if (loggedOut && path.endsWith('/cart') && (init?.method ?? 'GET') === 'GET') {
          return Response.json(
            { error: { code: 'UNAVAILABLE', message: 'Внутренняя ошибка корзины.' } },
            { status: 503 },
          )
        }
        const response = await transport(input, init)
        if (path.endsWith('/auth/logout') && response.ok) loggedOut = true
        return response
      }),
    )
    setup()

    const main = within(await screen.findByRole('main'))
    expect(await main.findByText('customer@example.com')).toBeVisible()
    await userEvent.click(main.getByRole('button', { name: 'Выйти' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось обновить гостевую корзину.',
    )
    expect(screen.queryByText('Внутренняя ошибка корзины.')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Откройте корзину' })).toHaveAttribute('href', '/cart')
  })
})
