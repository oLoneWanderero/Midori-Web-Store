import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'
import { checkoutAttemptStorageKey } from '../shared/lib/checkout-attempt-storage'

function setup(path: '/login' | '/register') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

describe('auth pages', () => {
  beforeEach(() => {
    sessionStorage.clear()
    const transport = createFixtureTransport()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init),
        ),
    )
  })

  afterEach(() => {
    sessionStorage.clear()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it.each(['/login', '/register'] as const)(
    'toggles password visibility on %s without losing input',
    async (path) => {
      setup(path)
      await screen.findByRole('heading', {
        level: 1,
        name: path === '/login' ? 'Вход' : 'Регистрация',
      })
      const main = within(screen.getByRole('main'))
      const password = main.getByLabelText('Пароль', { exact: true })
      await userEvent.type(password, 'Example-password-123')
      expect(password).toHaveAttribute('type', 'password')
      await userEvent.click(main.getByRole('checkbox', { name: 'Показать пароль' }))
      expect(password).toHaveAttribute('type', 'text')
      expect(password).toHaveValue('Example-password-123')
      if (path === '/register')
        expect(main.getByLabelText('Повторите пароль')).toHaveAttribute('type', 'text')
      await userEvent.click(main.getByRole('checkbox', { name: 'Показать пароль' }))
      expect(password).toHaveAttribute('type', 'password')
      if (path === '/register')
        expect(main.getByLabelText('Повторите пароль')).toHaveAttribute('type', 'password')
    },
  )

  it('opens login from the profile link and validates required fields', async () => {
    const router = setup('/login')
    await screen.findByRole('heading', { level: 1, name: 'Вход' })
    const main = within(screen.getByRole('main'))
    expect(main.getByRole('heading', { level: 1, name: 'Вход' })).toBeVisible()
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Профиль' }),
    ).toHaveAttribute('href', '/login')
    await userEvent.click(main.getByRole('button', { name: 'Войти' }))
    expect(main.getByLabelText('Электронная почта')).toHaveFocus()
    expect(main.getByText('Введите электронную почту.')).toBeVisible()
    expect(main.getByText('Введите пароль.')).toBeVisible()
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) => input.toString().endsWith('/auth/login')),
    ).toBe(false)
    await userEvent.click(main.getByRole('link', { name: 'Зарегистрироваться' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/register'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Регистрация' })).toBeVisible()
  })

  it('submits normalized login data once and opens the restored profile', async () => {
    sessionStorage.setItem(checkoutAttemptStorageKey, '{"pending":true}')
    const router = setup('/login')
    await screen.findByRole('heading', { level: 1, name: 'Вход' })
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Электронная почта'), '  CUSTOMER@EXAMPLE.COM ')
    await userEvent.type(main.getByLabelText('Пароль'), 'Midori123')
    await userEvent.click(main.getByRole('button', { name: 'Войти' }))
    expect(main.getByRole('button', { name: 'Войти' })).toBeDisabled()
    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Профиль' })).toBeVisible()
    const loginCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([input]) => input.toString().endsWith('/auth/login'))
    expect(loginCalls).toHaveLength(1)
    expect(JSON.parse(loginCalls[0]![1]?.body as string)).toEqual({
      email: 'customer@example.com',
      password: 'Midori123',
    })
    expect(screen.getByText('Анна Соколова')).toBeVisible()
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Профиль' }),
    ).toHaveAttribute('href', '/profile')
    expect(sessionStorage.getItem(checkoutAttemptStorageKey)).toBeNull()
  })

  it('shows the authoritative result after merging a guest cart', async () => {
    document.cookie = 'csrf_token=fixture-csrf-token; Path=/; SameSite=Lax'
    const added = await fetch('http://localhost/api/v1/cart/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf-token' },
      body: JSON.stringify({ sku_id: 21, quantity: 2 }),
    })
    expect(added.ok).toBe(true)
    const router = setup('/login')
    await screen.findByRole('heading', { level: 1, name: 'Вход' })
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Электронная почта'), 'customer@example.com')
    await userEvent.type(main.getByLabelText('Пароль'), 'Midori123')
    await userEvent.click(main.getByRole('button', { name: 'Войти' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
    expect(router.state.location.state).toEqual({
      cartMerge: {
        guestItemCount: 1,
        mergedItemCount: 1,
        adjustedItemCount: 0,
        removedItemCount: 0,
      },
    })
    expect(await screen.findByText('Корзина объединена с корзиной аккаунта.')).toBeVisible()
    expect(screen.getByText(/Перенесено без изменений: 1 позиция/)).toBeVisible()
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина, 2 товара' }),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }))
    expect(screen.queryByText('Корзина объединена с корзиной аккаунта.')).not.toBeInTheDocument()
    expect(router.state.location.state).toBeNull()
  })

  it('shows a safe login error without exposing the server message', async () => {
    setup('/login')
    await screen.findByRole('heading', { level: 1, name: 'Вход' })
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Электронная почта'), 'unknown@example.com')
    await userEvent.type(main.getByLabelText('Пароль'), 'WrongPass1')
    await userEvent.click(main.getByRole('button', { name: 'Войти' }))
    expect(await main.findByRole('alert')).toHaveTextContent('Неверная почта или пароль.')
    expect(main.queryByText('Учетные данные не совпали.')).not.toBeInTheDocument()
    expect(main.getByRole('button', { name: 'Войти' })).toBeEnabled()
  })

  it('validates registration and focuses the password confirmation mismatch', async () => {
    setup('/register')
    await screen.findByRole('heading', { level: 1, name: 'Регистрация' })
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Имя'), 'Анна')
    await userEvent.type(main.getByLabelText('Электронная почта'), 'anna@example.com')
    await userEvent.type(main.getByLabelText('Пароль'), 'password1')
    await userEvent.type(main.getByLabelText('Повторите пароль'), 'password2')
    await userEvent.click(main.getByRole('checkbox', { name: /Принимаю пользовательское/ }))
    await userEvent.click(main.getByRole('button', { name: 'Создать аккаунт' }))
    expect(main.getByText('Пароли не совпадают.')).toBeVisible()
    expect(main.getByLabelText('Повторите пароль')).toHaveFocus()
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) => input.toString().endsWith('/auth/register')),
    ).toBe(false)
  })

  it('places an allowlisted server error on the registration field', async () => {
    setup('/register')
    await screen.findByRole('heading', { level: 1, name: 'Регистрация' })
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Имя'), 'Анна')
    await userEvent.type(main.getByLabelText('Электронная почта'), 'customer@example.com')
    await userEvent.type(main.getByLabelText('Пароль'), 'password1')
    await userEvent.type(main.getByLabelText('Повторите пароль'), 'password1')
    await userEvent.click(main.getByRole('checkbox', { name: /Принимаю пользовательское/ }))
    await userEvent.click(main.getByRole('button', { name: 'Создать аккаунт' }))
    expect(await main.findByText('Аккаунт с такой почтой уже существует.')).toBeVisible()
    expect(main.getByLabelText('Электронная почта')).toHaveAttribute('aria-invalid', 'true')
    expect(main.getByLabelText('Электронная почта')).toHaveFocus()
    expect(main.queryByText('Адрес уже используется.')).not.toBeInTheDocument()
  })

  it('requires acknowledgement of the public documents before requesting mailbox verification', async () => {
    setup('/register')
    await screen.findByRole('heading', { level: 1, name: 'Регистрация' })
    const main = within(screen.getByRole('main'))
    await userEvent.type(main.getByLabelText('Имя'), 'Анна')
    await userEvent.type(main.getByLabelText('Электронная почта'), 'anna@example.com')
    await userEvent.type(main.getByLabelText('Пароль'), 'password1')
    await userEvent.type(main.getByLabelText('Повторите пароль'), 'password1')
    const documents = main.getByRole('checkbox', { name: /Принимаю пользовательское/ })
    expect(documents).not.toBeChecked()
    for (const [name, path] of [
      ['Пользовательское соглашение', '/terms'],
      ['Политика конфиденциальности', '/privacy'],
    ] as const) {
      const formLink = main.getByRole('link', { name })
      expect(formLink).toHaveAttribute('href', path)
      expect(formLink).toHaveAttribute('target', '_blank')
      expect(within(screen.getByRole('contentinfo')).getByRole('link', { name })).toHaveAttribute(
        'href',
        path,
      )
    }
    await userEvent.click(main.getByRole('button', { name: 'Создать аккаунт' }))
    expect(await main.findByRole('alert')).toHaveTextContent('Примите соглашение')
    expect(documents).toHaveFocus()
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) => input.toString().endsWith('/auth/register')),
    ).toBe(false)
    await userEvent.click(documents)
    await userEvent.click(main.getByRole('button', { name: 'Создать аккаунт' }))
    expect(await main.findByRole('heading', { name: 'Подтверждение регистрации' })).toBeVisible()
    expect(main.getByText(/Если эта почта ещё не зарегистрирована/)).toBeVisible()
    expect(main.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
    expect(main.getByRole('link', { name: 'восстановить пароль' })).toHaveAttribute(
      'href',
      '/forgot-password',
    )
    expect(main.getByRole('link', { name: 'Письмо не пришло' })).toHaveAttribute(
      'href',
      '/verify-email',
    )
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(([input]) => input.toString().endsWith('/auth/register')),
      ).toHaveLength(1),
    )
    const registration = vi
      .mocked(fetch)
      .mock.calls.find(([input]) => input.toString().endsWith('/auth/register'))
    expect(registration?.[1]?.body).toContain('"documents_accepted":true')
  })
})
