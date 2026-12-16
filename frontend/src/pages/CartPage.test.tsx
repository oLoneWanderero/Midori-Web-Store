import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'
import { productFixtures } from '../shared/api/testing/products'
import { createFixtureTransport } from '../shared/api/testing/transport'

function setup(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: 0 },
      mutations: { retry: false },
    },
  })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

function cartFor(product: (typeof productFixtures)[number], quantity: number) {
  const total = (Number(product.price) * quantity).toFixed(2)
  return {
    items: [
      {
        sku_id: product.id * 10 + 1,
        product_slug: product.slug,
        name: product.name,
        image_url: product.image_url,
        quantity,
        unit_price: product.price,
        line_total: total,
        available: true,
      },
    ],
    total_quantity: quantity,
    total,
    currency: 'RUB',
  }
}

const emptyCart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }

describe('cart flow', () => {
  let transport: ReturnType<typeof createFixtureTransport>

  beforeEach(() => {
    transport = createFixtureTransport()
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
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('subtracts items already in the cart from the product purchase limit', async () => {
    const product = productFixtures[1]!
    setup(`/products/${product.slug}`)
    await screen.findByRole('heading', { level: 1, name: product.name })
    const quantity = screen.getByLabelText('Количество')
    const add = screen.getByRole('button', { name: 'Добавить в корзину' })
    await waitFor(() => expect(add).toBeEnabled())
    expect(quantity).toHaveAttribute('max', '5')
    fireEvent.change(quantity, { target: { value: '3' } })
    await userEvent.click(add)
    await within(screen.getByRole('banner')).findByRole('link', { name: 'Корзина, 3 товара' })
    expect(quantity).toHaveValue(2)
    expect(quantity).toHaveAttribute('max', '2')
    expect(screen.getByRole('button', { name: 'Увеличить количество' })).toBeDisabled()
    await waitFor(() => expect(add).toBeEnabled())
    await userEvent.click(add)
    expect(await screen.findByText('Всё доступное количество уже в корзине.')).toBeVisible()
    expect(quantity).toBeDisabled()
    expect(add).toBeDisabled()
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина, 5 товаров' }),
    ).toBeVisible()
  })

  it('refreshes the product limit when stock changes before adding to the cart', async () => {
    const product = productFixtures[1]!
    let stockChanged = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/cart/items') && init?.method === 'POST') {
        stockChanged = true
        return Response.json(
          { error: { code: 'QUANTITY_CONFLICT', message: 'Количество изменилось.' } },
          { status: 409 },
        )
      }
      const response = await transport(input, init)
      if (stockChanged && path.endsWith(`/products/${product.slug}`)) {
        const detail = (await response.json()) as { sku: Record<string, unknown> }
        return Response.json({ ...detail, sku: { ...detail.sku, max_quantity: 1 } })
      }
      return response
    })
    setup(`/products/${product.slug}`)
    await screen.findByRole('heading', { level: 1, name: product.name })
    const add = screen.getByRole('button', { name: 'Добавить в корзину' })
    await waitFor(() => expect(add).toBeEnabled())
    const quantity = screen.getByLabelText('Количество')
    fireEvent.change(quantity, { target: { value: '3' } })
    await userEvent.click(add)
    expect(await screen.findByRole('alert')).toHaveTextContent('Количество или наличие изменилось.')
    await waitFor(() => expect(quantity).toHaveAttribute('max', '1'))
    expect(quantity).toHaveValue(1)
    expect(screen.getByRole('button', { name: 'Увеличить количество' })).toBeDisabled()
  })

  it('adds a chosen quantity, updates the header count, opens the cart, and removes the item', async () => {
    const product = productFixtures[1]!
    const router = setup(`/products/${product.slug}`)
    await screen.findByRole('heading', { level: 1, name: product.name })
    await userEvent.click(screen.getByRole('button', { name: 'Увеличить количество' }))
    await userEvent.click(screen.getByRole('button', { name: 'Добавить в корзину' }))
    expect(
      await within(screen.getByRole('region', { name: product.name })).findByRole('status'),
    ).toHaveTextContent('Товар добавлен в корзину')
    const cartLink = await within(screen.getByRole('banner')).findByRole('link', {
      name: 'Корзина, 2 товара',
    })
    await userEvent.click(cartLink)
    expect(router.state.location.pathname).toBe('/cart')
    expect(await screen.findByRole('heading', { level: 1, name: 'Корзина' })).toBeVisible()
    expect(screen.getByRole('heading', { level: 2, name: product.name })).toBeVisible()
    expect(screen.getByText(/255,00.*₽ за шт\./)).toBeVisible()
    expect(
      within(screen.getByRole('list', { name: 'Товары в корзине' })).getByText(/510,00.*₽/),
    ).toBeVisible()
    expect(within(screen.getByRole('complementary')).getByText(/510,00.*₽/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Перейти к оформлению' })).toHaveAttribute(
      'href',
      '/checkout',
    )
    await userEvent.click(
      screen.getByRole('button', { name: `Увеличить количество товара «${product.name}»` }),
    )
    expect(
      await within(screen.getByRole('banner')).findByRole('link', { name: 'Корзина, 3 товара' }),
    ).toBeVisible()
    expect(
      within(screen.getByRole('list', { name: 'Товары в корзине' })).getByText(/765,00.*₽/),
    ).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: `Удалить товар «${product.name}» из корзины` }),
    )
    expect(await screen.findByRole('heading', { name: 'Корзина пуста' })).toBeVisible()
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина' })).toBeVisible()
  })

  it('clears the entire cart and offers a return to the catalog', async () => {
    const product = productFixtures[2]!
    setup(`/products/${product.slug}`)
    await screen.findByRole('heading', { level: 1, name: product.name })
    await userEvent.click(screen.getByRole('button', { name: 'Добавить в корзину' }))
    await within(screen.getByRole('region', { name: product.name })).findByRole('status')
    await userEvent.click(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина, 1 товар' }),
    )
    await screen.findByRole('heading', { level: 1, name: 'Корзина' })
    await userEvent.click(screen.getByRole('button', { name: 'Очистить корзину' }))
    expect(await screen.findByRole('heading', { name: 'Корзина пуста' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Перейти в каталог' })).toHaveAttribute(
      'href',
      '/catalog',
    )
  })

  it('shows a safe loading error and retries the cart request', async () => {
    let fail = true
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/cart') && (init?.method ?? 'GET') === 'GET' && fail) {
        return Response.json(
          { error: { code: 'UNAVAILABLE', message: 'private cart detail' } },
          { status: 503 },
        )
      }
      return transport(input, init)
    })
    setup('/cart')
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем корзину')
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить корзину')
    expect(screen.queryByText('private cart detail')).not.toBeInTheDocument()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { name: 'Корзина пуста' })).toBeVisible()
  })

  it('refreshes the cart after a quantity conflict and keeps the accepted amount', async () => {
    const product = productFixtures[1]!
    setup(`/products/${product.slug}`)
    await screen.findByRole('heading', { level: 1, name: product.name })
    const increase = screen.getByRole('button', { name: 'Увеличить количество' })
    await userEvent.click(increase)
    await userEvent.click(increase)
    await userEvent.click(increase)
    await userEvent.click(increase)
    await userEvent.click(screen.getByRole('button', { name: 'Добавить в корзину' }))
    await within(screen.getByRole('region', { name: product.name })).findByRole('status')
    await userEvent.click(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина, 5 товаров' }),
    )
    const cartIncrease = await screen.findByRole('button', {
      name: `Увеличить количество товара «${product.name}»`,
    })
    await userEvent.click(cartIncrease)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Выбранное количество недоступно. Корзина обновлена по данным магазина.',
    )
    expect(screen.getByLabelText('Текущее количество')).toHaveTextContent('5')
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина, 5 товаров' }),
    ).toBeVisible()
  })

  it('marks an unavailable item and disables quantity changes', async () => {
    const product = productFixtures[1]!
    vi.mocked(fetch).mockResolvedValue(
      Response.json({
        items: [
          {
            sku_id: 21,
            product_slug: product.slug,
            name: product.name,
            image_url: product.image_url,
            quantity: 2,
            unit_price: '255.00',
            line_total: '510.00',
            available: false,
          },
        ],
        total_quantity: 2,
        total: '510.00',
        currency: 'RUB',
      }),
    )
    setup('/cart')
    expect(await screen.findByText('Нет в наличии')).toBeVisible()
    expect(screen.getByText('В корзине есть недоступные товары.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Перейти к оформлению' })).toBeDisabled()
    expect(screen.queryByRole('link', { name: 'Перейти к оформлению' })).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: `Уменьшить количество товара «${product.name}»` }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: `Увеличить количество товара «${product.name}»` }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: `Удалить товар «${product.name}» из корзины` }),
    ).toBeEnabled()
  })

  it('serializes overlapping changes so an older response cannot replace the final cart', async () => {
    const product = productFixtures[1]!
    let resolveUpdate!: (response: Response) => void
    const updateResponse = new Promise<Response>((resolve) => {
      resolveUpdate = resolve
    })
    const mutations: string[] = []
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = new URL(input.toString())
      const method = init?.method ?? 'GET'
      if (url.pathname.endsWith('/cart') && method === 'GET')
        return Promise.resolve(Response.json(cartFor(product, 1)))
      if (url.pathname.endsWith('/cart/items/21') && method === 'PATCH') {
        mutations.push('PATCH')
        return updateResponse
      }
      if (url.pathname.endsWith('/cart') && method === 'DELETE') {
        mutations.push('DELETE')
        return Promise.resolve(Response.json(emptyCart))
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${url.pathname}`))
    })
    setup('/cart')
    await screen.findByRole('heading', { level: 2, name: product.name })
    await userEvent.click(
      screen.getByRole('button', { name: `Увеличить количество товара «${product.name}»` }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Очистить корзину' }))
    expect(mutations).toEqual(['PATCH'])
    resolveUpdate(Response.json(cartFor(product, 2)))
    await waitFor(() => expect(mutations).toEqual(['PATCH', 'DELETE']))
    expect(await screen.findByRole('heading', { name: 'Корзина пуста' })).toBeVisible()
  })

  it('reconciles the cart when a mutation succeeds on the server but its response is lost', async () => {
    const product = productFixtures[1]!
    let serverQuantity = 1
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      const method = init?.method ?? 'GET'
      if (url.pathname.endsWith('/cart') && method === 'GET')
        return Response.json(cartFor(product, serverQuantity))
      if (url.pathname.endsWith('/cart/items/21') && method === 'PATCH') {
        serverQuantity = 2
        throw new TypeError('response lost')
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })
    setup('/cart')
    await screen.findByRole('heading', { level: 2, name: product.name })
    await userEvent.click(
      screen.getByRole('button', { name: `Увеличить количество товара «${product.name}»` }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить изменение.')
    await waitFor(() => expect(screen.getByLabelText('Текущее количество')).toHaveTextContent('2'))
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Корзина, 2 товара' }),
    ).toBeVisible()
  })

  it('keeps the last loaded cart visible when error recovery is also offline', async () => {
    const product = productFixtures[1]!
    let firstRead = true
    document.cookie = 'csrf_token=test-token; Path=/'
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      const method = init?.method ?? 'GET'
      if (url.pathname.endsWith('/cart') && method === 'GET' && firstRead) {
        firstRead = false
        return Response.json(cartFor(product, 1))
      }
      throw new TypeError('offline')
    })
    setup('/cart')
    await screen.findByRole('heading', { level: 2, name: product.name })
    await userEvent.click(
      screen.getByRole('button', { name: `Увеличить количество товара «${product.name}»` }),
    )
    expect(
      await screen.findByText(
        'Не удалось обновить корзину. Показаны последние загруженные данные.',
      ),
    ).toBeVisible()
    expect(screen.getByRole('heading', { level: 2, name: product.name })).toBeVisible()
    expect(screen.getByLabelText('Текущее количество')).toHaveTextContent('1')
  })
})
