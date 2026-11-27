import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path = '/staff/inventory') {
  const transport = createFixtureTransport()
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => transport(input, init)),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router }
}

describe('staff inventory', () => {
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

  it('shows server-computed balances and searches the warehouse list', async () => {
    const { router } = setup()
    expect(await screen.findByRole('heading', { level: 1, name: 'Склад' })).toBeVisible()
    expect(
      within(await screen.findByRole('region', { name: 'Складские позиции' })).getAllByRole(
        'article',
      ),
    ).toHaveLength(10)
    const stocked = screen
      .getByRole('heading', { level: 2, name: 'Гель для умывания Mori' })
      .closest('article')!
    expect(within(stocked).getAllByText('10')).toHaveLength(2)
    await userEvent.type(screen.getByLabelText('Поиск по товару или артикулу'), 'MID-006')
    await userEvent.click(screen.getByRole('button', { name: 'Найти' }))
    expect(router.state.location.search).toBe('?q=MID-006')
    expect(await screen.findByRole('heading', { level: 2, name: 'Витамин C Sora' })).toBeVisible()
    const pagination = within(screen.getByRole('navigation', { name: 'Страницы склада' }))
    expect(pagination.getByText('Страница 1')).toHaveAttribute('aria-current', 'page')
    expect(pagination.queryByRole('link')).not.toBeInTheDocument()
  })

  it('keeps the warehouse search as both pagination links appear and disappear', async () => {
    const { router } = setup('/staff/inventory?q=MID')
    const user = userEvent.setup()
    const pagination = () => within(screen.getByRole('navigation', { name: 'Страницы склада' }))

    await screen.findByText('Страница 1')
    expect(pagination().queryByRole('link', { name: 'Предыдущая' })).not.toBeInTheDocument()
    await user.click(pagination().getByRole('link', { name: 'Следующая' }))

    await screen.findByText('Страница 2')
    expect(router.state.location.search).toBe('?q=MID&page=2')
    expect(pagination().getByRole('link', { name: 'Предыдущая' })).toHaveAttribute(
      'href',
      '/staff/inventory?q=MID',
    )
    await user.click(pagination().getByRole('link', { name: 'Следующая' }))

    await screen.findByText('Страница 3')
    expect(router.state.location.search).toBe('?q=MID&page=3')
    expect(pagination().queryByRole('link', { name: 'Следующая' })).not.toBeInTheDocument()
    await user.click(pagination().getByRole('link', { name: 'Предыдущая' }))

    expect(await screen.findByText('Страница 2')).toBeVisible()
    expect(router.state.location.search).toBe('?q=MID&page=2')
  })

  it('records a receipt and refreshes balances and movement history', async () => {
    setup('/staff/inventory/21')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Гель для умывания Mori' }),
    ).toBeVisible()
    await userEvent.type(screen.getByLabelText('Количество поступления'), '3')
    await userEvent.type(screen.getByLabelText('Комментарий к поставке'), 'Поставка №204')
    await userEvent.click(screen.getByRole('button', { name: 'Записать поступление' }))
    expect(await screen.findByText('Поступление записано.')).toBeVisible()
    const balance = screen.getByRole('region', { name: 'Текущий остаток' })
    expect(within(balance).getAllByText('13')).toHaveLength(2)
    expect(await screen.findByText('Поставка №204')).toBeVisible()
    expect(screen.getByText('+3')).toBeVisible()
  })

  it('protects reserved units from write-off and allows a valid write-off', async () => {
    setup('/staff/inventory/41')
    await screen.findByRole('heading', { level: 1, name: 'Крем для рук Aki' })
    await userEvent.type(screen.getByLabelText('Количество списания'), '11')
    await userEvent.type(screen.getByLabelText('Причина списания'), 'Повреждение упаковки')
    await userEvent.click(screen.getByRole('button', { name: 'Записать списание' }))
    expect(
      await screen.findByText('Нельзя списать зарезервированные единицы. Уменьшите количество.'),
    ).toBeVisible()
    await userEvent.clear(screen.getByLabelText('Количество списания'))
    await userEvent.type(screen.getByLabelText('Количество списания'), '2')
    await userEvent.click(screen.getByRole('button', { name: 'Записать списание' }))
    expect(await screen.findByText('Списание записано.')).toBeVisible()
    expect(await screen.findByText('Повреждение упаковки')).toBeVisible()
    expect(screen.getByText('-2')).toBeVisible()
  })

  it('rejects an adjustment below the reservation and records a valid count', async () => {
    setup('/staff/inventory/41')
    await screen.findByRole('heading', { level: 1, name: 'Крем для рук Aki' })
    await userEvent.clear(screen.getByLabelText('Фактический остаток'))
    await userEvent.type(screen.getByLabelText('Фактический остаток'), '1')
    await userEvent.type(screen.getByLabelText('Причина корректировки'), 'Пересчёт на складе')
    await userEvent.click(screen.getByRole('button', { name: 'Скорректировать остаток' }))
    expect(
      await screen.findByText('Фактический остаток не может быть меньше зарезервированного.'),
    ).toBeVisible()
    await userEvent.clear(screen.getByLabelText('Фактический остаток'))
    await userEvent.type(screen.getByLabelText('Фактический остаток'), '15')
    await userEvent.click(screen.getByRole('button', { name: 'Скорректировать остаток' }))
    expect(await screen.findByText('Фактический остаток скорректирован.')).toBeVisible()
    expect(await screen.findByText('Пересчёт на складе')).toBeVisible()
    expect(screen.getByText('+3')).toBeVisible()
  })

  it('blocks manual operations for an inactive SKU', async () => {
    setup('/staff/inventory/51')
    await screen.findByRole('heading', { level: 1, name: 'Витаминный комплекс Mori' })
    expect(
      screen.getByText('Позиция неактивна. Поступление, списание и корректировка недоступны.'),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Записать поступление' })).not.toBeInTheDocument()
  })
})
