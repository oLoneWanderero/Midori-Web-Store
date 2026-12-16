import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import { productsQuery, type ProductSummary } from '../entities/product/catalog'
import { invalidateProductRatingQueries } from '../entities/review/queries'
import { api } from '../shared/api'
import { productFixtures } from '../shared/api/testing/products'
import { HomePage } from './HomePage'

const title = 'Товары с высоким рейтингом'

function product(id: number, average: number | null, count = 1): ProductSummary {
  return {
    ...productFixtures[id - 1]!,
    rating_average: average,
    rating_count: average === null ? 0 : count,
  }
}

function page(items: ProductSummary[]) {
  return { items, total: items.length, page: 1, page_size: 12 }
}

function renderHome() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

it('keeps the first four rated products in API order and refreshes them with the catalog', async () => {
  const leaders = [product(26, 5), product(2, 4.9, 10), product(17, 4.8, 5)]
  const fourth = product(3, 4.5, 2)
  const fifth = product(12, 4.5, 8)
  const read = vi.spyOn(api, 'request').mockResolvedValue(page([...leaders, fourth, fifth]))
  const client = renderHome()

  const list = within(await screen.findByRole('list'))
  const links = () => list.getAllByRole('link').map((link) => link.getAttribute('href'))
  expect(links()).toEqual(['/products/26', '/products/2', '/products/17', '/products/3'])
  expect(read).toHaveBeenCalledTimes(1)
  const [path, request] = read.mock.calls[0]!
  expect(path).toBe('/products')
  expect(Object.fromEntries(request?.query ?? [])).toEqual({
    page: '1',
    page_size: '12',
    sort: 'rating_desc',
  })
  const catalog = productsQuery('sort=rating_desc', 1, 12)
  expect(client.getQueryData(catalog.queryKey)?.items).toHaveLength(5)

  read.mockResolvedValue(page([...leaders, product(fifth.id, 4.6, 9), fourth]))
  await act(() => invalidateProductRatingQueries(client))
  await waitFor(() =>
    expect(links()).toEqual(['/products/26', '/products/2', '/products/17', '/products/12']),
  )
})

it.each([1, 2, 3, 4])('shows only the %i rated products in a mixed catalog', async (count) => {
  const rated = Array.from({ length: count }, (_, index) => product(index + 1, 1))
  vi.spyOn(api, 'request').mockResolvedValue(page([...rated, product(8, null)]))
  renderHome()

  expect(within(await screen.findByRole('list')).getAllByRole('article')).toHaveLength(count)
  expect(screen.queryByText('Нет оценок')).not.toBeInTheDocument()
})

it.each([
  { name: 'an empty catalog', items: [] },
  { name: 'products without ratings', items: [product(1, null), product(2, null)] },
])('hides the whole section for $name', async ({ items }) => {
  vi.spyOn(api, 'request').mockResolvedValue(page(items))
  renderHome()

  await waitFor(() => expect(screen.queryByRole('region', { name: title })).not.toBeInTheDocument())
  expect(screen.queryByRole('heading', { name: title })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Перейти в каталог' })).toBeVisible()
})

it('keeps the introduction and catalog link available through a delayed failure and retry', async () => {
  let rejectRequest!: (error: Error) => void
  vi.spyOn(api, 'request')
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRequest = reject
        }),
    )
    .mockResolvedValueOnce(page([product(1, 5)]))
  renderHome()

  const section = within(screen.getByRole('region', { name: title }))
  const intro = screen.getByRole('heading', { level: 1 })
  const catalogLink = screen.getByRole('link', { name: 'Перейти в каталог' })
  expect(section.getByRole('status')).toHaveTextContent('Загружаем товары')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(intro).toBeVisible()
  expect(catalogLink).toHaveAttribute('href', '/catalog')
  expect(catalogLink).toBeVisible()

  rejectRequest(new Error('Unavailable'))
  const error = await section.findByRole('alert')
  expect(error).toHaveTextContent('Не удалось загрузить товары')
  expect(screen.getAllByRole('alert')).toEqual([error])
  expect(intro).toBeVisible()
  expect(catalogLink).toBeVisible()
  await userEvent.click(section.getByRole('button', { name: 'Повторить' }))
  expect(await section.findByRole('article')).toBeVisible()
  expect(section.queryByRole('alert')).not.toBeInTheDocument()
})
