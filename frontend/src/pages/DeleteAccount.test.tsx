import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { currentUserQueryKey } from '../entities/user/model'
import { privateQueryKey } from '../shared/api/query-scopes'
import { createFixtureTransport } from '../shared/api/testing/transport'
import { checkoutAttemptStorageKey } from '../shared/lib/checkout-attempt-storage'

function setup(deletion?: () => Response | Promise<Response>) {
  const transport = createFixtureTransport()
  const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(input.toString()).pathname.endsWith('/me') && init?.method === 'DELETE') {
      if (deletion) return deletion()
      document.cookie = 'fixture_session=; Max-Age=0; Path=/'
      return new Response(null, { status: 204 })
    }
    return transport(input, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createMemoryRouter(routes, { initialEntries: ['/profile'] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  const deleteCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
  return { client, router, deleteCalls }
}

async function openDeletion() {
  await userEvent.click(await screen.findByRole('button', { name: 'Удалить аккаунт' }))
  return within(screen.getByRole('dialog', { name: 'Удалить аккаунт?' }))
}

describe('account deletion from profile', () => {
  beforeEach(() => {
    sessionStorage.clear()
    document.cookie = 'fixture_session=customer; Path=/; SameSite=Lax'
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })
  afterEach(() => {
    sessionStorage.clear()
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('requires confirmation and the current password, and cancelling sends nothing', async () => {
    const { deleteCalls } = setup()
    const dialog = await openDeletion()
    expect(dialog.getByText(/Заказы и служебная история сохранятся у магазина/)).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Отмена' })).toHaveFocus()
    await userEvent.click(dialog.getByRole('button', { name: 'Удалить навсегда' }))
    expect(dialog.getByText('Введите текущий пароль.')).toBeVisible()
    expect(deleteCalls()).toHaveLength(0)
    await userEvent.type(dialog.getByLabelText('Текущий пароль'), 'Midori123')
    await userEvent.click(dialog.getByRole('checkbox', { name: 'Показать пароль' }))
    expect(dialog.getByLabelText('Текущий пароль')).toHaveAttribute('type', 'text')
    await userEvent.click(dialog.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(deleteCalls()).toHaveLength(0)
    const reopened = await openDeletion()
    expect(reopened.getByLabelText('Текущий пароль')).toHaveValue('')
  })

  it('deletes once, clears private state and shows confirmed deletion on login', async () => {
    const { client, router, deleteCalls } = setup()
    const dialog = await openDeletion()
    client.setQueryData([...privateQueryKey, 'orders'], { private: true })
    client.setQueryData(['catalog', 'categories'], { public: true })
    sessionStorage.setItem(checkoutAttemptStorageKey, '{"pending":true}')
    await userEvent.type(dialog.getByLabelText('Текущий пароль'), 'Midori123')
    await userEvent.click(dialog.getByRole('button', { name: 'Удалить навсегда' }))
    expect(await screen.findByText('Аккаунт удалён. Все сеансы входа завершены.')).toBeVisible()
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(deleteCalls()).toHaveLength(1)
    expect(JSON.parse(deleteCalls()[0]![1]!.body as string)).toEqual({ password: 'Midori123' })
    expect(client.getQueryData(currentUserQueryKey)).toBeNull()
    expect(client.getQueryData([...privateQueryKey, 'orders'])).toBeUndefined()
    expect(client.getQueryData(['catalog', 'categories'])).toEqual({ public: true })
    expect(sessionStorage.getItem(checkoutAttemptStorageKey)).toBeNull()
    expect(screen.queryByText('customer@example.com')).not.toBeInTheDocument()
  })

  it.each([
    ['INVALID_PASSWORD', 400, 'Текущий пароль указан неверно.'],
    ['LAST_ADMIN', 409, 'Нельзя удалить последнего администратора.'],
    ['RATE_LIMITED', 429, 'Слишком много попыток.'],
  ])('keeps the account and shows a safe %s error', async (code, status, message) => {
    const { router } = setup(() =>
      Response.json({ error: { code, message: 'private-server-detail' } }, { status }),
    )
    const dialog = await openDeletion()
    await userEvent.type(dialog.getByLabelText('Текущий пароль'), 'Midori123')
    await userEvent.click(dialog.getByRole('button', { name: 'Удалить навсегда' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText('private-server-detail')).not.toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/profile')
    expect(screen.getByText('customer@example.com')).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Удалить навсегда' })).toBeEnabled()
  })

  it('prevents duplicate submission and closing while deletion is pending', async () => {
    let finish!: (response: Response) => void
    const { deleteCalls } = setup(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
    )
    const dialog = await openDeletion()
    await userEvent.type(dialog.getByLabelText('Текущий пароль'), 'Midori123')
    await userEvent.dblClick(dialog.getByRole('button', { name: 'Удалить навсегда' }))
    await waitFor(() => expect(deleteCalls()).toHaveLength(1))
    expect(dialog.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeVisible()
    finish(Response.json({ error: { code: 'UNAVAILABLE' } }, { status: 503 }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Не удалось удалить аккаунт.')
  })
})
