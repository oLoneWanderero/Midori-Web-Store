import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { cartQueryKey } from '../entities/cart/model'
import type { Cart } from '../entities/cart/model'
import { currentUserQueryKey } from '../entities/user/model'
import type { CurrentUser } from '../entities/user/model'
import { orderAttemptStorageKey } from '../features/checkout/model'

const availableCart: Cart = {
  items: [
    {
      sku_id: 21,
      product_slug: 'matcha-tea-yama',
      name: 'Матча Yama',
      image_url: null,
      quantity: 2,
      unit_price: '255.00',
      line_total: '510.00',
      available: true,
    },
    {
      sku_id: 31,
      product_slug: 'vitamin-c-aki-16',
      name: 'Витамин C Aki',
      image_url: null,
      quantity: 1,
      unit_price: '1305.00',
      line_total: '1305.00',
      available: true,
    },
  ],
  total_quantity: 3,
  total: '1815.00',
  currency: 'RUB',
}

const publicOrderResponse = (publicId: string) => ({
  public_id: publicId,
  status: 'NEW',
  created_at: '2026-09-28T02:15:00Z',
  reserved_until: '2026-09-29T02:15:00Z',
  items: availableCart.items.map(({ name, quantity, unit_price, line_total }) => ({
    name,
    quantity,
    unit_price,
    line_total,
  })),
  total_quantity: availableCart.total_quantity,
  total: availableCart.total,
  currency: 'RUB',
})

function setup(cart: Cart, user: CurrentUser | null = null) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
      mutations: { retry: false },
    },
  })
  client.setQueryData(cartQueryKey, cart)
  client.setQueryData(currentUserQueryKey, user)
  const router = createMemoryRouter(routes, { initialEntries: ['/checkout'] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, client }
}

function setupWithoutCache() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createMemoryRouter(routes, { initialEntries: ['/checkout'] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

async function reviewGuestContacts() {
  await screen.findByRole('heading', { level: 1, name: 'Оформление заказа' })
  await userEvent.type(screen.getByLabelText('Имя получателя'), 'Анна Соколова')
  await userEvent.type(screen.getByLabelText('Телефон'), '+7 (914) 123-45-67')
  await userEvent.click(screen.getByRole('button', { name: 'Проверить контакты' }))
  expect(await screen.findByText('Контактные данные заполнены.')).toBeVisible()
}

describe('checkout preparation', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    sessionStorage.clear()
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('shows order composition and pickup terms for a guest', async () => {
    setup(availableCart)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Оформление заказа' }),
    ).toBeVisible()
    const loginLink = screen.getByRole('link', { name: 'Войти' })
    expect(loginLink.parentElement).toHaveTextContent('Заказ можно оформить без аккаунта.')
    expect(loginLink).toHaveAttribute('href', '/login')
    const summary = within(screen.getByRole('complementary'))
    expect(summary.getByRole('list', { name: 'Состав заказа' })).toBeVisible()
    expect(summary.getByRole('link', { name: 'Матча Yama' })).toHaveAttribute(
      'href',
      '/products/matcha-tea-yama',
    )
    expect(summary.getByText(/1\s815,00.*₽/)).toBeVisible()
    expect(screen.getByText('Самовывоз из магазина')).toBeVisible()
    expect(screen.getByText('В магазине при получении')).toBeVisible()
  })

  it('validates guest contacts, shows a local review and allows editing', async () => {
    setup(availableCart)
    await screen.findByRole('heading', { level: 1, name: 'Оформление заказа' })
    await userEvent.click(screen.getByRole('button', { name: 'Проверить контакты' }))
    expect(screen.getByLabelText('Имя получателя')).toHaveFocus()
    expect(screen.getByText('Введите имя длиной не менее 2 символов.')).toBeVisible()
    expect(screen.getByText('Введите номер телефона.')).toBeVisible()

    await userEvent.type(screen.getByLabelText('Имя получателя'), 'Анна Соколова')
    await userEvent.type(screen.getByLabelText('Телефон'), '+7 (914) 123-45-67')
    await userEvent.type(
      screen.getByLabelText('Электронная почта (необязательно)'),
      'ANNA@EXAMPLE.COM',
    )
    await userEvent.type(
      screen.getByLabelText('Комментарий к заказу (необязательно)'),
      'Позвоните перед выдачей',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Проверить контакты' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Контактные данные заполнены.')
    expect(screen.getByText('anna@example.com')).toBeVisible()
    expect(screen.getByText('Позвоните перед выдачей')).toBeVisible()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Изменить' }))
    expect(screen.getByLabelText('Телефон')).toHaveValue('+7 (914) 123-45-67')
  })

  it('prefills name and email for an account without inventing a phone number', async () => {
    setup(availableCart, {
      id: 7,
      name: 'Анна Соколова',
      email: 'anna@example.com',
      role: 'CUSTOMER',
    })
    expect(
      await screen.findByText(
        'Имя и почта заполнены из профиля. Укажите номер телефона и проверьте данные.',
      ),
    ).toBeVisible()
    expect(screen.getByLabelText('Имя получателя')).toHaveValue('Анна Соколова')
    expect(screen.getByLabelText('Электронная почта (необязательно)')).toHaveValue(
      'anna@example.com',
    )
    expect(screen.getByLabelText('Телефон')).toHaveValue('')
    expect(screen.queryByRole('link', { name: 'Войти' })).not.toBeInTheDocument()
  })

  it('stops checkout when the cart contains an unavailable item', async () => {
    setup({
      ...availableCart,
      items: availableCart.items.map((item, index) =>
        index === 0 ? { ...item, available: false } : item,
      ),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('В заказе есть недоступные товары.')
    expect(screen.getByRole('link', { name: 'Вернуться в корзину' })).toHaveAttribute(
      'href',
      '/cart',
    )
    expect(screen.queryByLabelText('Имя получателя')).not.toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Состав заказа' })).toBeVisible()
  })

  it('handles an empty cart without showing the contact form', async () => {
    setup({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
    expect(await screen.findByRole('heading', { name: 'Корзина пуста' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Перейти в каталог' })).toHaveAttribute(
      'href',
      '/catalog',
    )
    expect(screen.queryByLabelText('Имя получателя')).not.toBeInTheDocument()
  })

  it('shows a safe cart loading error and allows a retry', async () => {
    let cartFails = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/auth/me'))
        return Response.json(
          { error: { code: 'AUTH_REQUIRED', message: 'private auth detail' } },
          { status: 401 },
        )
      if (url.pathname.endsWith('/cart') && cartFails)
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private cart detail' } },
          { status: 503 },
        )
      if (url.pathname.endsWith('/cart'))
        return Response.json({ items: [], total_quantity: 0, total: '0.00', currency: 'RUB' })
      throw new Error(`Unexpected request: ${url.pathname}`)
    })
    setupWithoutCache()
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем страницу')
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить корзину')
    expect(screen.queryByText('private cart detail')).not.toBeInTheDocument()
    cartFails = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { name: 'Корзина пуста' })).toBeVisible()
  })

  it('confirms an unchanged server preview without creating an order', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async () => Response.json(availableCart))
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))

    expect(await screen.findByRole('heading', { name: 'Данные подтверждены' })).toBeVisible()
    expect(screen.getByText('Контакты и состав заказа зафиксированы для оформления.')).toBeVisible()
    expect(
      screen.getByText('Наличие и цена будут проверены повторно при создании заказа.'),
    ).toBeVisible()
    const previewCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([input]) => input.toString().endsWith('/checkout/preview'))
    expect(previewCalls).toHaveLength(1)
    expect(previewCalls[0]![1]?.method).toBe('POST')
    expect(new Headers(previewCalls[0]![1]?.headers).get('X-CSRF-Token')).toBe('test-token')
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) => input.toString().endsWith('/orders')),
    ).toBe(false)

    const firstAttempt = JSON.parse(sessionStorage.getItem(orderAttemptStorageKey) ?? 'null') as {
      request: { client_request_id: string; items: unknown[]; unit_price?: unknown }
    }
    expect(firstAttempt.request.client_request_id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(firstAttempt.request.items).toEqual([
      { sku_id: 21, quantity: 2 },
      { sku_id: 31, quantity: 1 },
    ])
    expect(firstAttempt.request.unit_price).toBeUndefined()

    await userEvent.click(screen.getByRole('button', { name: 'Проверить ещё раз' }))
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(([input]) => input.toString().endsWith('/checkout/preview')),
      ).toHaveLength(2),
    )
    const repeatedAttempt = JSON.parse(
      sessionStorage.getItem(orderAttemptStorageKey) ?? 'null',
    ) as { request: { client_request_id: string } }
    expect(repeatedAttempt.request.client_request_id).toBe(firstAttempt.request.client_request_id)
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) => input.toString().endsWith('/orders')),
    ).toBe(false)
  })

  it('shows a changed price and requires another preview after acceptance', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    const changedCart: Cart = {
      ...availableCart,
      items: availableCart.items.map((item, index) =>
        index === 0 ? { ...item, unit_price: '275.00', line_total: '550.00' } : item,
      ),
      total: '1855.00',
    }
    vi.mocked(fetch).mockImplementation(async () => Response.json(changedCart))
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))

    expect(await screen.findByText(/Цена товара «Матча Yama» изменилась/)).toHaveTextContent(
      /255,00.*275,00/,
    )
    expect(screen.getByText(/Итог изменился/)).toHaveTextContent(/1\s815,00.*1\s855,00/)
    expect(within(screen.getByRole('complementary')).getByText(/1\s855,00.*₽/)).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Данные подтверждены' })).not.toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: 'Принять изменения и проверить снова' }),
    )
    expect(await screen.findByRole('heading', { name: 'Данные подтверждены' })).toBeVisible()
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => input.toString().endsWith('/checkout/preview')),
    ).toHaveLength(2)
  })

  it('blocks confirmation when preview marks a product unavailable', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    const unavailableCart: Cart = {
      ...availableCart,
      items: availableCart.items.map((item, index) =>
        index === 0 ? { ...item, available: false } : item,
      ),
    }
    vi.mocked(fetch).mockResolvedValue(Response.json(unavailableCart))
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))

    expect(await screen.findByText('Товар «Матча Yama» больше недоступен.')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Оформление пока недоступно' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Вернуться в корзину' })).toHaveAttribute(
      'href',
      '/cart',
    )
    expect(
      screen.queryByRole('button', { name: 'Принять изменения и проверить снова' }),
    ).not.toBeInTheDocument()
  })

  it('keeps preview errors safe and allows retrying the same step', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    let fails = true
    vi.mocked(fetch).mockImplementation(async () =>
      fails
        ? Response.json(
            { error: { code: 'UNAVAILABLE', message: 'private preview detail' } },
            { status: 503 },
          )
        : Response.json(availableCart),
    )
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось проверить заказ. Попробуйте ещё раз.',
    )
    expect(screen.queryByText('private preview detail')).not.toBeInTheDocument()
    fails = false
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    expect(await screen.findByRole('heading', { name: 'Данные подтверждены' })).toBeVisible()
  })

  it('submits the frozen request and opens only the confirmed order', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    const publicId = '30000000-0000-4000-8000-000000000001'
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders')) return Response.json({ public_id: publicId }, { status: 201 })
      if (path.endsWith(`/orders/public/${publicId}`))
        return Response.json(publicOrderResponse(publicId))
      throw new Error(`Unexpected request: ${path}`)
    })
    const { router, client } = setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    expect(await screen.findByRole('heading', { name: 'Данные подтверждены' })).toBeVisible()
    const frozenAttempt = JSON.parse(sessionStorage.getItem(orderAttemptStorageKey) ?? 'null') as {
      request: Record<string, unknown>
    }

    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/order/${publicId}`))
    expect(await screen.findByRole('heading', { name: 'Заказ 30000000' })).toBeVisible()
    const orderCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([input]) => input.toString().endsWith('/orders'))
    expect(orderCalls).toHaveLength(1)
    expect(JSON.parse(orderCalls[0]![1]?.body as string)).toEqual(frozenAttempt.request)
    expect(new Headers(orderCalls[0]![1]?.headers).get('X-CSRF-Token')).toBe('test-token')
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()
    expect(client.getQueryData(cartQueryKey)).toEqual({
      items: [],
      total_quantity: 0,
      total: '0.00',
      currency: 'RUB',
    })
  })

  it('keeps the same request after a lost response and resolves it by retrying', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    const publicId = '30000000-0000-4000-8000-000000000001'
    let orderCalls = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders')) {
        orderCalls += 1
        if (orderCalls === 1) throw new TypeError('Response was lost')
        return Response.json({ public_id: publicId })
      }
      if (path.endsWith(`/orders/public/${publicId}`))
        return Response.json(publicOrderResponse(publicId))
      throw new Error(`Unexpected request: ${path}`)
    })
    let { router } = setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    const original = JSON.parse(sessionStorage.getItem(orderAttemptStorageKey) ?? 'null') as {
      request: Record<string, unknown>
    }

    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))
    expect(await screen.findByRole('heading', { name: 'Результат пока неизвестен' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Изменить' })).toBeDisabled()
    const unknown = JSON.parse(sessionStorage.getItem(orderAttemptStorageKey) ?? 'null') as {
      status: string
      request: Record<string, unknown>
    }
    expect(unknown.status).toBe('unknown')
    expect(unknown.request).toEqual(original.request)

    cleanup()
    ;({ router } = setup(availableCart))
    expect(await screen.findByRole('heading', { name: 'Результат пока неизвестен' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить результат' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/order/${publicId}`))
    const sentBodies = vi
      .mocked(fetch)
      .mock.calls.filter(([input]) => input.toString().endsWith('/orders'))
      .map(([, init]) => JSON.parse(init?.body as string) as unknown)
    expect(sentBodies).toEqual([original.request, original.request])
  })

  it('does not show success when the order response is malformed', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders')) return Response.json({ status: 'NEW' })
      throw new Error(`Unexpected request: ${path}`)
    })
    const { router } = setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Сервер не подтвердил создание заказа.',
    )
    expect(router.state.location.pathname).toBe('/checkout')
    expect(screen.queryByRole('heading', { name: 'Заказ 30000000' })).not.toBeInTheDocument()
  })

  it('returns server validation to safe contact field errors', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders'))
        return Response.json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'private validation detail',
              details: { fields: { phone: 'INVALID', email: 'INVALID', internal_note: 'SECRET' } },
            },
          },
          { status: 422 },
        )
      throw new Error(`Unexpected request: ${path}`)
    })
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    expect(
      await screen.findByRole('heading', { name: 'Проверьте контактные данные' }),
    ).toBeVisible()
    expect(screen.getByLabelText('Телефон')).toHaveValue('+7 (914) 123-45-67')
    expect(screen.getByText('Проверьте номер телефона.')).toBeVisible()
    expect(screen.getByText('Проверьте электронную почту.')).toBeVisible()
    expect(screen.queryByText('private validation detail')).not.toBeInTheDocument()
    expect(screen.queryByText('SECRET')).not.toBeInTheDocument()
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()
  })

  it('reloads the cart and requires a new preview after an order conflict', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    let cartReads = 0
    const changedCart: Cart = {
      ...availableCart,
      items: availableCart.items.map((item, index) =>
        index === 0 ? { ...item, quantity: 1, line_total: '255.00' } : item,
      ),
      total_quantity: 2,
      total: '1560.00',
    }
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders'))
        return Response.json(
          { error: { code: 'QUANTITY_CONFLICT', message: 'private stock detail' } },
          { status: 409 },
        )
      if (path.endsWith('/cart')) {
        cartReads += 1
        return Response.json(changedCart)
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    expect(await screen.findByRole('heading', { name: 'Корзина изменилась' })).toBeVisible()
    await waitFor(() => expect(cartReads).toBe(1))
    expect(within(screen.getByRole('complementary')).getByText(/1\s560,00.*₽/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Оформить заказ' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Проверить контакты' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Проверить заказ' })).not.toBeInTheDocument()
    expect(screen.queryByText('private stock detail')).not.toBeInTheDocument()
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()
  })

  it('discards an idempotency conflict without silently generating another key', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders'))
        return Response.json(
          { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'private key detail' } },
          { status: 409 },
        )
      throw new Error(`Unexpected request: ${path}`)
    })
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    expect(
      await screen.findByRole('heading', { name: 'Повторную отправку подтвердить не удалось' }),
    ).toBeVisible()
    expect(
      vi.mocked(fetch).mock.calls.filter(([input]) => input.toString().endsWith('/orders')),
    ).toHaveLength(1)
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()
    expect(screen.queryByText('private key detail')).not.toBeInTheDocument()
  })

  it('sends an account owner to login when the checkout session expires', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders'))
        return Response.json(
          { error: { code: 'SESSION_EXPIRED', message: 'private session detail' } },
          { status: 401 },
        )
      throw new Error(`Unexpected request: ${path}`)
    })
    const { router, client } = setup(availableCart, {
      id: 7,
      name: 'Анна Соколова',
      email: 'anna@example.com',
      role: 'CUSTOMER',
    })
    await screen.findByRole('heading', { level: 1, name: 'Оформление заказа' })
    await userEvent.type(screen.getByLabelText('Телефон'), '+7 (914) 123-45-67')
    await userEvent.click(screen.getByRole('button', { name: 'Проверить контакты' }))
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    await userEvent.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.location.state).toMatchObject({ returnTo: '/checkout', reason: 'expired' })
    expect(client.getQueryData(currentUserQueryKey)).toBeNull()
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()
    expect(screen.queryByText('private session detail')).not.toBeInTheDocument()
  })

  it('sends only one request after a double click', async () => {
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/checkout/preview')) return Response.json(availableCart)
      if (path.endsWith('/orders')) return new Promise<Response>(() => undefined)
      throw new Error(`Unexpected request: ${path}`)
    })
    setup(availableCart)
    await reviewGuestContacts()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить заказ' }))
    await screen.findByRole('heading', { name: 'Данные подтверждены' })
    await userEvent.dblClick(screen.getByRole('button', { name: 'Оформить заказ' }))

    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.filter(([input]) => input.toString().endsWith('/orders')),
      ).toHaveLength(1),
    )
    expect(screen.getByRole('button', { name: 'Оформить заказ' })).toBeDisabled()
  })
})
