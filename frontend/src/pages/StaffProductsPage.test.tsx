import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path = '/staff/products', transport = createFixtureTransport()) {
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

async function fillNewProduct() {
  await userEvent.type(screen.getByLabelText('Название'), 'Маска для лица Hikari')
  await userEvent.selectOptions(screen.getByLabelText('Категория'), '2')
  await userEvent.selectOptions(screen.getByLabelText('Бренд'), '1')
  await userEvent.selectOptions(
    screen.getByLabelText('Страна происхождения'),
    screen.getByRole('option', { name: 'Таиланд' }),
  )
  await userEvent.type(screen.getByLabelText('Производитель'), 'Hikari Labs')
  await userEvent.type(
    screen.getByLabelText('Описание'),
    'Тканевая маска для ежедневного ухода за кожей.',
  )
  await userEvent.type(
    screen.getByLabelText('Состав и материалы'),
    'Тканевая основа, увлажняющая сыворотка.',
  )
  await userEvent.type(screen.getByLabelText('Количество в упаковке'), '1')
  await userEvent.selectOptions(screen.getByLabelText('Единица'), 'PCS')
  await userEvent.type(screen.getByLabelText('Цена, ₽'), '390')
}

describe('staff assortment', () => {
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

  it('shows products and filters the working list', async () => {
    const { router } = setup()
    expect(await screen.findByRole('heading', { level: 1, name: 'Ассортимент' })).toBeVisible()
    expect(
      within(await screen.findByRole('region', { name: 'Товары магазина' })).getAllByRole(
        'article',
      ),
    ).toHaveLength(10)
    await userEvent.selectOptions(screen.getByLabelText('Состояние'), 'PUBLISHED')
    expect(await screen.findAllByText('Опубликован')).not.toHaveLength(0)
    expect(router.state.location.search).toBe('?status=published')

    await userEvent.clear(screen.getByLabelText('Поиск по названию или артикулу'))
    await userEvent.type(screen.getByLabelText('Поиск по названию или артикулу'), 'MID-005')
    await userEvent.click(screen.getByRole('button', { name: 'Найти' }))
    expect(router.state.location.search).toContain('q=MID-005')
  })

  it('validates required fields before creating a product', async () => {
    setup('/staff/products/new')
    expect(await screen.findByRole('heading', { level: 1, name: 'Новый товар' })).toBeVisible()
    expect(screen.queryByLabelText('Штрихкод')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Адрес товара')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Артикул')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Создать товар' }))
    expect(screen.getByText('Заполните поле «Название».')).toBeVisible()
    expect(screen.getByText('Выберите категорию.')).toBeVisible()
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([input, init]) =>
            input.toString().endsWith('/staff/products') && init?.method === 'POST',
        ),
    ).toBe(false)
  })

  it('creates a product with an image, publishes it and exposes it in the catalog', async () => {
    const { router } = setup('/staff/products/new')
    await screen.findByRole('heading', { level: 1, name: 'Новый товар' })
    await fillNewProduct()
    const file = new File(['image'], 'hikari.webp', { type: 'image/webp' })
    await userEvent.upload(screen.getByLabelText('Файлы товара'), file)
    await userEvent.click(screen.getByRole('button', { name: 'Создать товар' }))

    expect(
      await screen.findByText('Товар создан. Проверьте карточку и опубликуйте её.'),
    ).toBeVisible()
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/products/31'))
    const article = (await screen.findByText(/^MID-\d{6}$/)).textContent!
    expect(screen.getByText('/products/31')).toBeVisible()
    expect(screen.getByLabelText('Страна происхождения')).toHaveValue('TH')
    expect(await screen.findByText('hikari')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))
    expect(await screen.findByText('Товар опубликован и доступен в каталоге.')).toBeVisible()
    expect(screen.getByText('Опубликован')).toBeVisible()

    await router.navigate('/catalog?q=Маска+для+лица+Hikari')
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Маска для лица Hikari' }),
    ).toBeVisible()
    await userEvent.click(
      screen.getByRole('link', { name: 'Открыть товар «Маска для лица Hikari»' }),
    )
    expect(router.state.location.pathname).toBe('/products/31')
    await screen.findByRole('heading', { level: 1, name: 'Маска для лица Hikari' })
    expect(screen.getByText(article)).toBeVisible()
    expect(screen.getByText('Таиланд')).toBeVisible()
  }, 15_000)

  it('preserves the article and address when renaming an existing product', async () => {
    const { fetchMock } = setup('/staff/products/1')
    await screen.findByRole('heading', { level: 1, name: /Пенка для умывания/ })
    expect(screen.getByText('MID-001')).toBeVisible()
    expect(screen.getByLabelText('Страна происхождения')).toHaveValue('JP')
    expect(screen.getByRole('link', { name: '/products/1' })).toBeVisible()
    expect(screen.queryByLabelText('Артикул')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Адрес товара')).not.toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Название'))
    await userEvent.type(screen.getByLabelText('Название'), 'Новое название')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    expect(await screen.findByText('Изменения сохранены.')).toBeVisible()
    expect(screen.getByText('MID-001')).toBeVisible()
    expect(screen.getByRole('link', { name: '/products/1' })).toBeVisible()
    const saved = fetchMock.mock.calls.find(
      ([url, init]) => url.toString().endsWith('/staff/products/1') && init?.method === 'PUT',
    )!
    const body = JSON.parse(saved[1].body)
    expect(body).not.toHaveProperty('slug')
    expect(body.sku).not.toHaveProperty('sku')
  })

  it('uploads, reorders, selects and removes product images', async () => {
    setup('/staff/products/1')
    expect(
      await screen.findByRole('heading', { level: 1, name: /Пенка для умывания/ }),
    ).toBeVisible()
    const files = [
      new File(['a'], 'front.webp', { type: 'image/webp' }),
      new File(['b'], 'back.webp', { type: 'image/webp' }),
    ]
    await userEvent.upload(screen.getByLabelText('Добавить изображения'), files)
    await userEvent.click(screen.getByRole('button', { name: 'Загрузить выбранные' }))
    expect(await screen.findByText('Изображения загружены.')).toBeVisible()
    expect(screen.getByText('front')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Поднять изображение 2' }))
    await userEvent.click(screen.getAllByRole('radio')[1]!)
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить порядок' }))
    expect(await screen.findByText('Порядок изображений сохранён.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Удалить изображение 1' }))
    expect(await screen.findByText('Изображение удалено.')).toBeVisible()
  })

  it('archives a product only after confirmation', async () => {
    setup('/staff/products/1')
    await screen.findByRole('heading', { level: 1, name: /Пенка для умывания/ })
    await userEvent.click(screen.getByRole('button', { name: 'Перенести в архив' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Оставить товар' })).toHaveFocus()
    await userEvent.click(dialog.getByRole('button', { name: 'Перенести в архив' }))
    expect(await screen.findByText('Товар перенесён в архив.')).toBeVisible()
    expect(screen.getByText('В архиве')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Опубликовать' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Добавить изображения')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сохранить порядок' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('radio').every((radio) => radio.hasAttribute('disabled'))).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Удалить изображение 1' }))
    expect(await screen.findByText('Изображение удалено.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Удалить изображение 1' })).not.toBeInTheDocument()
    expect(screen.getByText('В архиве')).toBeVisible()
    expect(screen.getByText(/Изображений пока нет/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Восстановить' }))
    const restoreDialog = within(screen.getByRole('dialog'))
    expect(restoreDialog.getByRole('button', { name: 'Отмена' })).toHaveFocus()
    await userEvent.click(restoreDialog.getByRole('button', { name: 'Восстановить товар' }))
    expect(await screen.findByText('Товар восстановлен в черновики.')).toBeVisible()
    expect(screen.getByText('Черновик')).toBeVisible()
    expect(screen.getByLabelText('Добавить изображения')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Опубликовать' })).toBeVisible()
  })

  it('removes the last published image and displays the catalog placeholder', async () => {
    const { router } = setup('/staff/products/1')
    await screen.findByRole('heading', { level: 1, name: /Пенка для умывания/ })
    await userEvent.click(screen.getByRole('button', { name: 'Удалить изображение 1' }))
    expect(await screen.findByText('Изображение удалено.')).toBeVisible()
    expect(screen.getByText('Опубликован')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Удалить изображение 1' })).not.toBeInTheDocument()
    await router.navigate('/catalog?q=Пенка+для+умывания')
    const heading = await screen.findByRole('heading', { level: 3, name: 'Пенка для умывания Aki' })
    expect(within(heading.closest('article')!).getByAltText('')).toHaveAttribute(
      'src',
      '/images/product-placeholder.svg',
    )
  })

  it('publishes a product without uploading an image', async () => {
    const { router } = setup('/staff/products/new')
    await screen.findByRole('heading', { level: 1, name: 'Новый товар' })
    await fillNewProduct()
    await userEvent.click(screen.getByRole('button', { name: 'Создать товар' }))
    await screen.findByRole('heading', { level: 1, name: 'Маска для лица Hikari' })
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))
    expect(await screen.findByText('Товар опубликован и доступен в каталоге.')).toBeVisible()
    await router.navigate('/catalog?q=Маска+для+лица+Hikari')
    const heading = await screen.findByRole('heading', { level: 3, name: 'Маска для лица Hikari' })
    expect(within(heading.closest('article')!).getByAltText('')).toHaveAttribute(
      'src',
      '/images/product-placeholder.svg',
    )
  }, 15_000)

  it('deletes an unused product from the list only after confirmation', async () => {
    const { router } = setup('/staff/products/new')
    await screen.findByRole('heading', { level: 1, name: 'Новый товар' })
    await fillNewProduct()
    await userEvent.click(screen.getByRole('button', { name: 'Создать товар' }))
    await screen.findByRole('heading', { level: 1, name: 'Маска для лица Hikari' })
    await router.navigate('/staff/products?q=Маска')
    const row = (
      await screen.findByRole('heading', { level: 2, name: 'Маска для лица Hikari' })
    ).closest('article')!
    await userEvent.click(within(row).getByRole('button', { name: /Удалить товар/ }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Отмена' })).toHaveFocus()
    await userEvent.click(dialog.getByRole('button', { name: 'Отмена' }))
    expect(row).toBeVisible()
    await userEvent.click(within(row).getByRole('button', { name: /Удалить товар/ }))
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Удалить товар',
      }),
    )
    expect(await screen.findByText('Товар удалён.')).toBeVisible()
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Маска для лица Hikari' }),
      ).not.toBeInTheDocument(),
    )
  }, 15_000)

  it('explains deletion constraints and keeps the product in the list', async () => {
    setup()
    const heading = await screen.findByRole('heading', { level: 2, name: 'Гель для умывания Mori' })
    await userEvent.click(
      within(heading.closest('article')!).getByRole('button', { name: /Удалить товар/ }),
    )
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Удалить товар',
      }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Нельзя удалить товар, пока на складе есть остаток или резерв.',
    )
    expect(heading).toBeVisible()
  })
})
