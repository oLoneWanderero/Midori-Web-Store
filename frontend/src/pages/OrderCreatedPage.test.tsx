import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'

const publicId = '30000000-0000-4000-8000-000000000001'
const publicOrder = {
  public_id: publicId,
  status: 'NEW',
  created_at: '2026-09-28T02:15:00Z',
  reserved_until: '2026-09-29T02:15:00Z',
  items: [
    { name: 'Матча Yama', quantity: 2, unit_price: '255.00', line_total: '510.00' },
    { name: 'Витамин C Aki', quantity: 1, unit_price: '1305.00', line_total: '1305.00' },
  ],
  total_quantity: 3,
  total: '1815.00',
  currency: 'RUB',
}

const emptyCart = {
  items: [],
  total_quantity: 0,
  total: '0.00',
  currency: 'RUB',
}

type PublicOrderResponse = () => Response | Promise<Response>

function mockPageRequests(orderResponse: PublicOrderResponse) {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const path = new URL(input.toString()).pathname
    if (path.endsWith('/cart')) return Response.json(emptyCart)
    if (path.endsWith('/products'))
      return Response.json({ items: [], total: 0, page: 1, page_size: 12 })
    if (path.endsWith('/auth/me')) {
      return Response.json(
        { error: { code: 'AUTH_REQUIRED', message: 'Authentication required' } },
        { status: 401 },
      )
    }
    if (path.includes('/orders/public/')) return orderResponse()
    throw new Error(`Unexpected request: ${path}`)
  })
}

function publicOrderRequests() {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input]) => new URL(input.toString()).pathname.includes('/orders/public/'))
}

function setup(path = `/order/${publicId}`) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

describe('public order page', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows loading while the public order is requested', async () => {
    mockPageRequests(() => new Promise<Response>(() => undefined))
    setup()
    expect(await screen.findByText('Загружаем заказ…')).toBeVisible()
    expect(screen.queryByText('Матча Yama')).not.toBeInTheDocument()
  })

  it('loads status, positions, total, creation date and reservation without private contacts', async () => {
    mockPageRequests(() =>
      Response.json({
        ...publicOrder,
        customer_name: 'Скрытое имя',
        phone: '+7 999 000-00-00',
        email: 'private@example.com',
        comment: 'private comment',
      }),
    )
    setup()

    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ 30000000' })).toBeVisible()
    expect(screen.getByText('Принят')).toBeVisible()
    const composition = within(screen.getByRole('region', { name: 'Состав заказа' }))
    expect(composition.getByText('Матча Yama')).toBeVisible()
    expect(composition.getByText(/1\s815,00.*₽/)).toBeVisible()
    expect(screen.getByText('3 шт.')).toBeVisible()
    expect(screen.getByText('Оформлен')).toBeVisible()
    expect(screen.getByText('Резерв до')).toBeVisible()
    expect(document.querySelector(`time[datetime="${publicOrder.created_at}"]`)).toBeInTheDocument()
    const reservation = document.querySelector(`time[datetime="${publicOrder.reserved_until}"]`)
    expect(reservation).toBeInTheDocument()
    expect(reservation).toHaveTextContent(/(?:UTC|GMT[+-]\d{1,2})/)
    expect(screen.queryByText('Скрытое имя')).not.toBeInTheDocument()
    expect(screen.queryByText('+7 999 000-00-00')).not.toBeInTheDocument()
    expect(screen.queryByText('private@example.com')).not.toBeInTheDocument()
    expect(screen.queryByText('private comment')).not.toBeInTheDocument()

    const [input, init] = publicOrderRequests()[0]!
    expect(new URL(input.toString()).pathname).toBe(`/api/v1/orders/public/${publicId}`)
    expect(init?.method).toBe('GET')
    expect(init?.credentials).toBe('include')
  })

  it('shows the same safe not-found state for an unknown or malformed public id', async () => {
    mockPageRequests(() =>
      Response.json(
        { error: { code: 'ORDER_NOT_FOUND', message: 'private lookup detail' } },
        { status: 404 },
      ),
    )
    const router = setup()
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeVisible()
    expect(screen.queryByText('private lookup detail')).not.toBeInTheDocument()

    await router.navigate('/order/not-a-public-id')
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeVisible()
    expect(publicOrderRequests()).toHaveLength(1)
  })

  it('keeps server errors safe and retries the read', async () => {
    let fails = true
    mockPageRequests(() =>
      fails
        ? Response.json(
            { error: { code: 'UNAVAILABLE', message: 'private infrastructure detail' } },
            { status: 503 },
          )
        : Response.json(publicOrder),
    )
    setup()

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заказ')
    expect(screen.queryByText('private infrastructure detail')).not.toBeInTheDocument()
    fails = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказ 30000000' })).toBeVisible()
  })

  it('rejects a malformed successful response', async () => {
    mockPageRequests(() => Response.json({ ...publicOrder, total: 1815 }))
    setup()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заказ')
    await waitFor(() => expect(publicOrderRequests()).toHaveLength(1))
    expect(screen.queryByText('Матча Yama')).not.toBeInTheDocument()
  })

  it('loads the current status again after returning to the page', async () => {
    let status = 'NEW'
    mockPageRequests(() =>
      Response.json({
        ...publicOrder,
        status,
        reserved_until: status === 'COMPLETED' ? null : publicOrder.reserved_until,
      }),
    )
    const router = setup()
    expect(await screen.findByText('Принят')).toBeVisible()

    await router.navigate('/')
    expect(
      await screen.findByRole('heading', { name: /Ближе к Азии.*Маленькие открытия/ }),
    ).toBeVisible()
    status = 'COMPLETED'
    await router.navigate(`/order/${publicId}`)

    expect(await screen.findByText('Получен')).toBeVisible()
    expect(publicOrderRequests()).toHaveLength(2)
  })

  it('keeps the last confirmed order visible if a background refresh fails', async () => {
    let fails = false
    mockPageRequests(() =>
      fails
        ? Response.json(
            { error: { code: 'UNAVAILABLE', message: 'private refresh detail' } },
            { status: 503 },
          )
        : Response.json(publicOrder),
    )
    const router = setup()
    expect(await screen.findByText('Принят')).toBeVisible()

    await router.navigate('/')
    expect(
      await screen.findByRole('heading', { name: /Ближе к Азии.*Маленькие открытия/ }),
    ).toBeVisible()
    fails = true
    await router.navigate(`/order/${publicId}`)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Показаны последние загруженные сведения',
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Заказ 30000000' })).toBeVisible()
    expect(screen.queryByText('private refresh detail')).not.toBeInTheDocument()
  })
})
