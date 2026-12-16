import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path: string, session: 'admin' | 'staff' = 'admin') {
  document.cookie = `fixture_session=${session}; Path=/; SameSite=Lax`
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

describe('catalog and user management', () => {
  beforeEach(() => vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined))
  afterEach(() => {
    document.cookie = 'fixture_session=; Max-Age=0; Path=/'
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('creates a category and preserves the edit form after a slug conflict', async () => {
    setup('/admin/categories')
    expect(await screen.findByRole('heading', { level: 1, name: 'Категории' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить категорию' }))
    await userEvent.type(await screen.findByLabelText('Название'), 'Подарки')
    await userEvent.type(screen.getByLabelText('Адрес категории'), 'gifts')
    await userEvent.click(screen.getByRole('button', { name: 'Создать категорию' }))
    const created = await screen.findByRole('heading', { level: 2, name: 'Подарки' })
    await userEvent.click(
      within(created.closest('article')!).getByRole('button', { name: 'Изменить' }),
    )
    const slug = screen.getByLabelText('Адрес категории')
    await userEvent.clear(slug)
    await userEvent.type(slug, 'body')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить категорию' }))
    expect(await screen.findByText('Такой адрес уже используется.')).toBeVisible()
    expect(slug).toHaveValue('body')
  })

  it('explains category dependencies instead of archiving an active branch', async () => {
    setup('/admin/categories')
    const heading = await screen.findByRole('heading', { level: 2, name: 'Уход и красота' })
    await userEvent.click(
      within(heading.closest('article')!).getByRole('button', { name: 'В архив' }),
    )
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Архивировать' }),
    )
    expect(
      await screen.findByText(
        'Сначала перенесите или архивируйте дочерние разделы и товары этой категории.',
      ),
    ).toBeVisible()
    expect(within(heading.closest('article')!).getByText('Активна')).toBeVisible()
  })

  it('changes a user role, blocks the account, and protects the current administrator', async () => {
    setup('/admin/users')
    await screen.findByRole('heading', { level: 1, name: 'Пользователи' })
    const anna = (await screen.findByRole('heading', { level: 2, name: 'Анна Соколова' })).closest(
      'article',
    )!
    await userEvent.selectOptions(within(anna).getByLabelText('Системная роль'), 'STAFF')
    await userEvent.click(within(anna).getByRole('button', { name: 'Сменить роль' }))
    await waitFor(() => expect(within(anna).getByLabelText('Системная роль')).toHaveValue('STAFF'))
    await userEvent.click(within(anna).getByRole('button', { name: 'Заблокировать' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(/Анна Соколова \(customer@example\.com\)/)
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Заблокировать' }))
    const updatedAnna = (
      await screen.findByRole('heading', { level: 2, name: 'Анна Соколова' })
    ).closest('article')!
    expect(await within(updatedAnna).findByText('Заблокирован')).toBeVisible()
    const self = screen
      .getByRole('heading', { level: 2, name: 'Мария Волкова' })
      .closest('article')!
    expect(within(self).getByRole('button', { name: 'Заблокировать' })).toBeDisabled()
    expect(within(self).getByText('Собственную роль и доступ изменять нельзя.')).toBeVisible()
  })

  it('allows staff to manage brands and explains product dependencies', async () => {
    setup('/staff/brands', 'staff')
    expect(await screen.findByRole('heading', { level: 1, name: 'Бренды' })).toBeVisible()
    const aki = (await screen.findByRole('heading', { level: 2, name: 'Aki' })).closest('article')!
    await userEvent.click(within(aki).getByRole('button', { name: 'В архив' }))
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Архивировать' }),
    )
    expect(
      await screen.findByText('Сначала перенесите или архивируйте товары этого бренда.'),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить бренд' }))
    await userEvent.type(await screen.findByLabelText('Название'), 'Hana')
    await userEvent.type(screen.getByLabelText('Адрес бренда'), 'hana')
    await userEvent.click(screen.getByRole('button', { name: 'Создать бренд' }))
    expect(await screen.findByRole('heading', { level: 2, name: 'Hana' })).toBeVisible()
  })

  it('does not expose administrative pages to staff', async () => {
    setup('/admin/categories', 'staff')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Недостаточно прав' }),
    ).toBeVisible()
    expect(screen.queryByRole('heading', { level: 1, name: 'Категории' })).not.toBeInTheDocument()
  })

  it.each(['category', 'brand'] as const)(
    'deletes an unused %s after confirmation',
    async (kind) => {
      const category = kind === 'category'
      setup(category ? '/admin/categories' : '/staff/brands')
      await screen.findByRole('heading', { level: 1, name: category ? 'Категории' : 'Бренды' })
      await userEvent.click(
        screen.getByRole('button', { name: category ? 'Добавить категорию' : 'Добавить бренд' }),
      )
      await userEvent.type(await screen.findByLabelText('Название'), 'Hana')
      await userEvent.type(
        screen.getByLabelText(category ? 'Адрес категории' : 'Адрес бренда'),
        'hana',
      )
      await userEvent.click(
        screen.getByRole('button', { name: category ? 'Создать категорию' : 'Создать бренд' }),
      )
      const heading = await screen.findByRole('heading', { level: 2, name: 'Hana' })
      await userEvent.click(
        within(heading.closest('article')!).getByRole('button', { name: 'Удалить' }),
      )
      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.getByRole('button', { name: 'Отмена' })).toHaveFocus()
      await userEvent.click(dialog.getByRole('button', { name: 'Удалить' }))
      await waitFor(() =>
        expect(screen.queryByRole('heading', { level: 2, name: 'Hana' })).not.toBeInTheDocument(),
      )
    },
  )
})
