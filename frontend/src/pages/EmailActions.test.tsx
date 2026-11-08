import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'

const token = 'A'.repeat(43)
const cart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }

function setup(path: string) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  )
  return { client, router }
}
const calls = (path: string) =>
  vi.mocked(fetch).mock.calls.filter(([input]) => new URL(input.toString()).pathname.endsWith(path))

describe('email confirmation and password recovery', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    document.cookie = 'csrf_token=test-csrf-token; Path=/'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const path = new URL(input.toString()).pathname
        if (path.endsWith('/auth/me'))
          return Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 })
        if (path.endsWith('/cart')) return Response.json(cart)
        return new Response(null, { status: 204 })
      }),
    )
  })
  afterEach(() => {
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('offers recovery from login and sends the email without revealing account existence', async () => {
    setup('/login')
    await userEvent.click(await screen.findByRole('link', { name: 'Забыли пароль?' }))
    await screen.findByRole('heading', { name: 'Восстановление пароля' })
    await userEvent.type(screen.getByLabelText('Электронная почта'), 'Anna@Example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Отправить ссылку' }))
    expect(
      await screen.findByText(/Если для этой почты существует доступный аккаунт/),
    ).toBeVisible()
    expect(JSON.parse(String(calls('/password-reset/request')[0]?.[1]?.body))).toEqual({
      email: 'anna@example.com',
    })
  })

  it.each(['new@example.com', 'existing@example.com'])(
    'explains the generic registration response for %s and offers recovery with the same email',
    async (email) => {
      const { router } = setup('/register')
      await screen.findByRole('heading', { level: 1, name: 'Регистрация' })
      await userEvent.type(screen.getByLabelText('Имя'), 'Анна')
      await userEvent.type(screen.getByLabelText('Электронная почта'), email)
      await userEvent.type(screen.getByLabelText('Пароль', { exact: true }), 'password1')
      await userEvent.type(screen.getByLabelText('Повторите пароль'), 'password1')
      await userEvent.click(screen.getByRole('checkbox', { name: /Принимаю пользовательское/ }))
      await userEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }))

      expect(
        await screen.findByRole('heading', { name: 'Подтверждение регистрации' }),
      ).toBeVisible()
      expect(screen.getByText(/Если эта почта ещё не зарегистрирована/)).toBeVisible()
      expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
      const recovery = screen.getByRole('link', { name: 'восстановить пароль' })
      expect(recovery).toHaveAttribute('href', '/forgot-password')
      expect(calls('/auth/register')).toHaveLength(1)
      expect(calls('/password-reset/request')).toHaveLength(0)

      await userEvent.click(recovery)
      await screen.findByRole('heading', { name: 'Восстановление пароля' })
      expect(screen.getByLabelText('Электронная почта')).toHaveValue(email)
      expect(router.state.location.search).toBe('')
      await userEvent.click(screen.getByRole('button', { name: 'Отправить ссылку' }))
      expect(
        await screen.findByText(/Если для этой почты существует доступный аккаунт/),
      ).toBeVisible()
      expect(JSON.parse(String(calls('/password-reset/request')[0]?.[1]?.body))).toEqual({
        email,
      })
    },
  )

  it('removes the token from the URL and waits for explicit mailbox confirmation', async () => {
    const { router } = setup('/verify-email#token=' + token)
    const confirm = await screen.findByRole('button', { name: 'Подтвердить почту' })
    await waitFor(() => expect(router.state.location.hash).toBe(''))
    expect(calls('/email-verification/confirm')).toHaveLength(0)
    await userEvent.click(confirm)
    expect(await screen.findByRole('heading', { name: 'Почта подтверждена' })).toBeVisible()
    expect(calls('/email-verification/confirm')).toHaveLength(1)
    expect(JSON.parse(String(calls('/email-verification/confirm')[0]?.[1]?.body))).toEqual({
      token,
    })
    expect(calls('/auth/login')).toHaveLength(0)
  })

  it('shows expired-link recovery and never displays server internals', async () => {
    const fallback = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      new URL(input.toString()).pathname.endsWith('/email-verification/confirm')
        ? Response.json(
            { error: { code: 'INVALID_EMAIL_TOKEN', message: 'private-smtp-detail' } },
            { status: 400 },
          )
        : fallback(input, init),
    )
    setup('/verify-email#token=' + token)
    await userEvent.click(await screen.findByRole('button', { name: 'Подтвердить почту' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Ссылка недействительна')
    expect(screen.queryByText('private-smtp-detail')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Электронная почта'), 'anna@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Отправить письмо повторно' }))
    expect(await screen.findByText(/Если регистрация ещё не завершена/)).toBeVisible()
    expect(
      screen.getByText(/Если аккаунт уже создан, письмо подтверждения не отправляется/),
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'восстановить пароль' })).toHaveAttribute(
      'href',
      '/forgot-password',
    )
  })

  it('rejects malformed links before allowing a password submission', async () => {
    const { router } = setup('/reset-password#token=invalid')
    expect(await screen.findByRole('alert')).toHaveTextContent('Откройте действующую ссылку')
    expect(screen.queryByRole('button', { name: 'Сохранить пароль' })).not.toBeInTheDocument()
    await waitFor(() => expect(router.state.location.hash).toBe(''))
    expect(calls('/password-reset/confirm')).toHaveLength(0)
  })

  it('checks password confirmation, preserves visibility controls and clears the session after reset', async () => {
    const { router, client } = setup('/reset-password#token=' + token)
    await screen.findByRole('heading', { name: 'Новый пароль' })
    await waitFor(() => expect(router.state.location.hash).toBe(''))
    await userEvent.type(
      screen.getByLabelText('Новый пароль', { selector: 'input' }),
      'replacement-password',
    )
    await userEvent.type(screen.getByLabelText('Повторите пароль'), 'different-password')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }))
    expect(await screen.findByText('Пароли не совпадают.')).toBeVisible()
    expect(calls('/password-reset/confirm')).toHaveLength(0)
    await userEvent.clear(screen.getByLabelText('Повторите пароль'))
    await userEvent.type(screen.getByLabelText('Повторите пароль'), 'replacement-password')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Показать пароль' }))
    expect(screen.getByLabelText('Новый пароль', { selector: 'input' })).toHaveAttribute(
      'type',
      'text',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }))
    expect(await screen.findByRole('heading', { name: 'Пароль изменён' })).toBeVisible()
    expect(calls('/password-reset/confirm')).toHaveLength(1)
    expect(JSON.parse(String(calls('/password-reset/confirm')[0]?.[1]?.body))).toEqual({
      token,
      password: 'replacement-password',
    })
    expect(client.getQueryData(['private', 'auth', 'me'])).not.toBeTruthy()
  })
})
