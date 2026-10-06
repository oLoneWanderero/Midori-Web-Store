import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path = '/staff/orders/218', transport = createFixtureTransport()) {
  const fetchMock = vi
    .fn()
    .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => transport(input, init))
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

describe('staff order details', () => {
  beforeEach(() => {
    document.cookie = 'fixture_session=staff; Path=/; SameSite=Lax'
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })

  afterEach(() => {
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows positions, contacts, reservation and chronological history', async () => {
    setup()
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ №218' })).toBeVisible()
    expect(screen.getAllByText('Готов к получению')[0]).toBeVisible()
    expect(screen.getByText('Заказ собран и ожидает покупателя.')).toBeVisible()

    const items = within(screen.getByRole('region', { name: 'Состав заказа' }))
    expect(items.getByText('Витамин C Aki')).toBeVisible()
    expect(items.getByText(/Артикул MID-218 · SKU 1218/)).toBeVisible()
    expect(items.getByText(/700,00.*₽/)).toBeVisible()

    const details = within(screen.getByRole('complementary', { name: 'Сведения о заказе' }))
    expect(details.getByRole('link', { name: '+7 (914) 123-45-67' })).toHaveAttribute(
      'href',
      'tel:+79141234567',
    )
    expect(details.getByRole('link', { name: 'customer218@example.com' })).toHaveAttribute(
      'href',
      'mailto:customer218@example.com',
    )
    expect(details.getByText('50000000-0000-4000-8000-000000000218')).toBeVisible()

    const history = within(screen.getByRole('region', { name: 'История заказа' }))
    expect(history.getAllByRole('listitem')).toHaveLength(3)
    expect(history.getByText('Покупатель: Максим Орлов')).toBeVisible()
    expect(history.getAllByText('Сотрудник: Ирина Морозова')).toHaveLength(2)
    expect(history.getAllByRole('time')).toHaveLength(3)
    expect(history.getAllByRole('listitem')[2]).toHaveAttribute('aria-current', 'step')
  })

  it('opens details from the staff queue', async () => {
    const { router } = setup('/staff')
    const queue = within(await screen.findByRole('region', { name: 'Заказы магазина' }))
    await userEvent.click(queue.getAllByRole('link', { name: 'Подробнее' })[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ №220' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/staff/orders/220')
    expect(screen.getByText('Позвоните перед выдачей')).toBeVisible()
    expect(screen.getByText('Не указана')).toBeVisible()
  })

  it('uses one safe not-found state for unknown and malformed identifiers', async () => {
    const { router, fetchMock } = setup('/staff/orders/999')
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeVisible()
    const detailCalls = () =>
      fetchMock.mock.calls.filter(([input]) =>
        /\/staff\/orders\/\d+$/.test(new URL(input.toString()).pathname),
      )
    expect(detailCalls()).toHaveLength(1)

    await router.navigate('/staff/orders/not-an-id')
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeVisible()
    expect(detailCalls()).toHaveLength(1)
  })

  it('keeps service errors private and retries the detail', async () => {
    const fixture = createFixtureTransport()
    let fails = true
    setup('/staff/orders/218', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/218') && fails)
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private database detail' } },
          { status: 503 },
        )
      return fixture(input, init)
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заказ')
    expect(screen.queryByText('private database detail')).not.toBeInTheDocument()
    fails = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ №218' })).toBeVisible()
  })

  it('reloads the current status and history after returning to the order', async () => {
    const fixture = createFixtureTransport()
    let detailReads = 0
    const { router } = setup('/staff/orders/218', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      const response = await fixture(input, init)
      if (!path.endsWith('/staff/orders/218')) return response
      detailReads += 1
      if (detailReads === 1) return response
      const value = (await response.json()) as { history: { created_at: string }[] }
      const lastEventTime = Date.parse(value.history.at(-1)!.created_at)
      return Response.json({
        ...value,
        status: 'COMPLETED',
        reserved_until: null,
        history: [
          ...value.history,
          {
            id: 2189,
            status: 'COMPLETED',
            created_at: new Date(lastEventTime + 1).toISOString(),
            actor_type: 'STAFF',
            actor_name: 'Ирина Морозова',
          },
        ],
      })
    })
    expect((await screen.findAllByText('Готов к получению'))[0]).toBeVisible()
    await router.navigate('/staff')
    expect(await screen.findByRole('heading', { name: 'Заказы магазина' })).toBeVisible()
    await router.navigate('/staff/orders/218')
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ №218' })).toBeVisible()
    const history = within(await screen.findByRole('region', { name: 'История заказа' }))
    expect(await history.findByText('Получен')).toBeVisible()
    expect(history.getAllByRole('listitem')).toHaveLength(4)
    expect(detailReads).toBe(2)
  })

  it('starts assembly directly and exposes the next valid command', async () => {
    setup('/staff/orders/220')
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    expect(actions.getByRole('button', { name: 'Начать сборку' })).toBeVisible()
    expect(actions.queryByRole('button', { name: 'Отметить готовым' })).not.toBeInTheDocument()

    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))
    expect(await actions.findByText('Сборка заказа начата.')).toBeVisible()
    expect(actions.getByRole('button', { name: 'Отметить готовым' })).toBeVisible()
    expect(actions.queryByRole('button', { name: 'Начать сборку' })).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'История заказа' })).getAllByRole('listitem'),
    ).toHaveLength(2)
  })

  it('reads the latest order after another employee wins the command race', async () => {
    const fixture = createFixtureTransport()
    let commandCalls = 0
    setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling') && init?.method === 'POST') {
        commandCalls += 1
        await fixture(input, init)
        return Response.json(
          {
            error: {
              code: 'ORDER_STATE_CONFLICT',
              message: 'state changed',
              details: { current_status: 'ASSEMBLING' },
            },
          },
          { status: 409 },
        )
      }
      return fixture(input, init)
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))

    expect(
      await actions.findByText('Состояние заказа изменилось. Показаны актуальные данные.'),
    ).toBeVisible()
    expect(actions.getByRole('button', { name: 'Отметить готовым' })).toBeVisible()
    expect(screen.getAllByText('Собирается')[0]).toBeVisible()
    expect(commandCalls).toBe(1)
  })

  it('prevents a duplicate command while the first request is in progress', async () => {
    const fixture = createFixtureTransport()
    let commandCalls = 0
    setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling') && init?.method === 'POST')
        commandCalls += 1
      return fixture(input, init)
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    const button = actions.getByRole('button', { name: 'Начать сборку' })
    fireEvent.click(button)
    fireEvent.click(button)

    expect(await actions.findByText('Сборка заказа начата.')).toBeVisible()
    expect(commandCalls).toBe(1)
  })

  it('confirms an unknown command result by reading the order again', async () => {
    const fixture = createFixtureTransport()
    let commandCalls = 0
    setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling') && init?.method === 'POST') {
        commandCalls += 1
        await fixture(input, init)
        throw new TypeError('response lost')
      }
      return fixture(input, init)
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))

    expect(
      await actions.findByText('Сборка заказа начата. Состояние подтверждено после проверки.'),
    ).toBeVisible()
    expect(actions.getByRole('button', { name: 'Отметить готовым' })).toBeVisible()
    expect(commandCalls).toBe(1)
  })

  it('requires a successful refresh before retrying an unconfirmed command', async () => {
    const fixture = createFixtureTransport()
    let commandSent = false
    let reconciliationUnavailable = true
    setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling') && init?.method === 'POST') {
        commandSent = true
        await fixture(input, init)
        throw new TypeError('response lost')
      }
      if (path.endsWith('/staff/orders/220') && commandSent && reconciliationUnavailable) {
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private detail' } },
          { status: 503 },
        )
      }
      return fixture(input, init)
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))

    expect(await actions.findByRole('alert')).toHaveTextContent(
      'Результат команды не удалось проверить',
    )
    expect(actions.getByRole('button', { name: 'Начать сборку' })).toBeDisabled()
    const refresh = actions.getByRole('button', { name: 'Обновить данные' })
    reconciliationUnavailable = false
    await userEvent.click(refresh)

    expect(await actions.findByText('Данные заказа обновлены.')).toBeVisible()
    expect(actions.getByRole('button', { name: 'Отметить готовым' })).toBeVisible()
    expect(actions.queryByRole('button', { name: 'Обновить данные' })).not.toBeInTheDocument()
  })

  it('shows an expired reservation returned during command reconciliation', async () => {
    const fixture = createFixtureTransport()
    let expired = false
    setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling') && init?.method === 'POST') {
        expired = true
        return Response.json(
          {
            error: {
              code: 'ORDER_STATE_CONFLICT',
              message: 'expired',
              details: { current_status: 'EXPIRED' },
            },
          },
          { status: 409 },
        )
      }
      const response = await fixture(input, init)
      if (!expired || !path.endsWith('/staff/orders/220') || init?.method === 'POST')
        return response
      const value = (await response.json()) as { history: { created_at: string }[] }
      const lastEventTime = Date.parse(value.history.at(-1)!.created_at)
      return Response.json({
        ...value,
        status: 'EXPIRED',
        reserved_until: null,
        history: [
          ...value.history,
          {
            id: 2209,
            status: 'EXPIRED',
            created_at: new Date(lastEventTime + 1).toISOString(),
            actor_type: 'SYSTEM',
            actor_name: null,
          },
        ],
      })
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))

    expect(
      await actions.findByText('Срок резерва истёк. Показаны актуальные данные заказа.'),
    ).toBeVisible()
    expect(actions.getByText('Для текущего статуса действий нет.')).toBeVisible()
    expect(screen.getAllByText('Срок резерва истёк')[0]).toBeVisible()
    expect(screen.getByText('Система')).toBeVisible()
  })

  it('marks an assembling order ready and refreshes its reservation', async () => {
    setup('/staff/orders/219')
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Отметить готовым' }))
    expect(
      await actions.findByText('Заказ отмечен готовым к получению. Срок резерва обновлён.'),
    ).toBeVisible()
    expect(actions.getByRole('button', { name: 'Подтвердить выдачу' })).toBeVisible()
    expect(screen.getAllByText('Готов к получению')[0]).toBeVisible()
    expect(
      within(screen.getByRole('region', { name: 'История заказа' })).getAllByRole('listitem'),
    ).toHaveLength(3)
  })

  it('confirms handoff in a dialog before completing an order', async () => {
    setup('/staff/orders/218')
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Подтвердить выдачу' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Выдать заказ №218?' }))
    expect(dialog.getByText(/покупатель получил и оплатил заказ/)).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Вернуться к заказу' })).toHaveFocus()

    await userEvent.click(dialog.getByRole('button', { name: 'Подтвердить выдачу' }))
    expect(await actions.findByText('Выдача подтверждена. Заказ завершён.')).toBeVisible()
    expect(screen.getAllByText('Получен')[0]).toBeVisible()
    expect(actions.getByText('Для текущего статуса действий нет.')).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('confirms cancellation and removes the reservation', async () => {
    setup('/staff/orders/217')
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Отменить заказ' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Отменить заказ №217?' }))
    expect(dialog.getByText(/Резерв товаров будет снят/)).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Не отменять' })).toHaveFocus()

    await userEvent.click(dialog.getByRole('button', { name: 'Подтвердить отмену' }))
    expect(await actions.findByText('Заказ отменён. Резерв товаров снят.')).toBeVisible()
    expect(screen.getAllByText('Отменён')[0]).toBeVisible()
    expect(screen.getByText('Не действует')).toBeVisible()
    expect(actions.getByText('Для текущего статуса действий нет.')).toBeVisible()
  })

  it('does not expose commands for terminal orders', async () => {
    setup('/staff/orders/215')
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    expect(actions.getByText('Для текущего статуса действий нет.')).toBeVisible()
    expect(actions.queryByRole('button')).not.toBeInTheDocument()
  })

  it('keeps command errors safe and allows an explicit retry', async () => {
    const fixture = createFixtureTransport()
    let fails = true
    setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling') && fails)
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private database detail' } },
          { status: 503 },
        )
      return fixture(input, init)
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))
    expect(await actions.findByRole('alert')).toHaveTextContent(
      'Не удалось изменить состояние заказа',
    )
    expect(actions.queryByText('private database detail')).not.toBeInTheDocument()

    fails = false
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))
    expect(await actions.findByText('Сборка заказа начата.')).toBeVisible()
  })

  it('removes private order data when the session expires during a command', async () => {
    const fixture = createFixtureTransport()
    const { router } = setup('/staff/orders/220', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders/220/start-assembling'))
        return Response.json(
          { error: { code: 'SESSION_EXPIRED', message: 'private session detail' } },
          { status: 401 },
        )
      return fixture(input, init)
    })
    const actions = within(await screen.findByRole('region', { name: 'Действия с заказом' }))
    await userEvent.click(actions.getByRole('button', { name: 'Начать сборку' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Вход' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/login')
    expect(screen.queryByText('Анна Соколова')).not.toBeInTheDocument()
    expect(screen.queryByText('private session detail')).not.toBeInTheDocument()
  })
})
