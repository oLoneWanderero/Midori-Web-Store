import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path = '/staff', transport = createFixtureTransport()) {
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

describe('staff order queue', () => {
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

  it('shows the current queue and opens the second page', async () => {
    const { router } = setup()
    expect(await screen.findByRole('heading', { level: 1, name: 'Заказы магазина' })).toBeVisible()
    const queue = within(await screen.findByRole('region', { name: 'Заказы магазина' }))
    expect(queue.getAllByRole('article')).toHaveLength(10)
    expect(queue.getByText('ЗАКАЗ №220')).toBeVisible()
    expect(queue.getAllByText('Принят')[0]).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: 'Следующая' }))
    expect(await screen.findByText('Страница 2')).toBeVisible()
    expect(router.state.location.search).toBe('?page=2')
    expect(
      within(screen.getByRole('region', { name: 'Заказы магазина' })).getAllByRole('article'),
    ).toHaveLength(3)
  })

  it('filters by status, resets the page and preserves the filter in pagination links', async () => {
    const { router, fetchMock } = setup('/staff?page=2')
    await screen.findByRole('heading', { level: 1, name: 'Заказы магазина' })
    await userEvent.selectOptions(screen.getByLabelText('Статус заказа'), 'ready')

    await screen.findByText('ЗАКАЗ №218')
    expect(router.state.location.search).toBe('?status=ready')
    const requestUrls = fetchMock.mock.calls.map(([input]) => new URL(input.toString()))
    expect(
      requestUrls.some(
        (url) =>
          url.pathname.endsWith('/staff/orders') &&
          url.searchParams.get('status') === 'READY' &&
          url.searchParams.get('page') === '1',
      ),
    ).toBe(true)
    const queue = within(screen.getByRole('region', { name: 'Заказы магазина' }))
    expect(queue.getAllByRole('article')).toHaveLength(3)
    expect(queue.getAllByText('Готов к получению')).toHaveLength(3)
  })

  it('shows a useful empty state for a filtered queue', async () => {
    setup('/staff?status=ready', createFixtureTransport('empty'))
    expect(
      await screen.findByRole('heading', { name: 'Нет заказов с таким статусом' }),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Показать все заказы' }))
    expect(screen.getByLabelText('Статус заказа')).toHaveValue('')
  })

  it('returns to the first filtered page when the URL points beyond the results', async () => {
    const { router } = setup('/staff?status=ready&page=2')
    expect(await screen.findByText('ЗАКАЗ №218')).toBeVisible()
    expect(router.state.location.search).toBe('?status=ready')
    expect(
      within(screen.getByRole('region', { name: 'Заказы магазина' })).getAllByRole('article'),
    ).toHaveLength(3)
  })

  it('keeps service errors private and retries the queue', async () => {
    const fixture = createFixtureTransport()
    let fails = true
    setup('/staff', async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
      if (path.endsWith('/staff/orders') && fails)
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private database detail' } },
          { status: 503 },
        )
      return fixture(input, init)
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заказы')
    expect(screen.queryByText('private database detail')).not.toBeInTheDocument()
    fails = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('region', { name: 'Заказы магазина' })).toBeVisible()
  })
})
