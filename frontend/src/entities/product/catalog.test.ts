import { describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { parseFilters, parseProductPage, productsQuery } from './catalog'
import { categoryFixture } from '../../shared/api/testing/categories'
import {
  filterFixture,
  fixtureProductPage,
  productFixtures,
} from '../../shared/api/testing/products'

describe('catalog response validation', () => {
  it('accepts the database money limit and rejects prices above it', () => {
    const response = fixtureProductPage(new URLSearchParams())
    const withPrice = (price: string) => ({
      ...response,
      items: response.items.map((item) => ({ ...item, price })),
    })
    expect(parseProductPage(withPrice('9999999999.99'), 1, 12).items[0]?.price).toBe(
      '9999999999.99',
    )
    expect(() => parseProductPage(withPrice('10000000000.00'), 1, 12)).toThrow()
  })
  it('reads filter dictionaries and a paginated response', () => {
    expect(parseFilters(filterFixture)).toEqual(filterFixture)
    expect(
      parseProductPage(fixtureProductPage(new URLSearchParams('page=2&page_size=12')), 2, 12).items,
    ).toHaveLength(12)
  })
  it('accepts empty and fixed price ranges', () => {
    expect(parseFilters({ ...filterFixture, price_range: null }).price_range).toBeNull()
    expect(
      parseFilters({ ...filterFixture, price_range: { min: '0.00', max: '0.00' } }).price_range,
    ).toEqual({ min: '0.00', max: '0.00' })
  })
  it.each([
    undefined,
    { min: '10.00', max: '9.99' },
    { min: -1, max: '10.00' },
    { min: '-1.00', max: '10.00' },
    { min: '0.00', max: 'NaN' },
    { min: '0.00', max: '10000000000.00' },
  ])('rejects invalid catalog price limits: %j', (price_range) => {
    expect(() => parseFilters({ ...filterFixture, price_range })).toThrow()
  })
  it('rejects wrong pagination metadata, malformed prices, and unsafe images', () => {
    const response = fixtureProductPage(new URLSearchParams())
    expect(() => parseProductPage({ ...response, page: 2 }, 1, 12)).toThrow()
    expect(() => parseProductPage({ ...response, total: -1 }, 1, 12)).toThrow()
    expect(() =>
      parseProductPage(
        { ...response, items: response.items.map((item) => ({ ...item, price: 'NaN' })) },
        1,
        12,
      ),
    ).toThrow()
    expect(() =>
      parseProductPage(
        {
          ...response,
          items: response.items.map((item) => ({
            ...item,
            image_url: 'http://example.com/product.jpg',
          })),
        },
        1,
        12,
      ),
    ).toThrow()
    expect(() =>
      parseProductPage(
        {
          ...response,
          items: response.items.map((item) => ({
            ...item,
            image_url: '//example.com/product.jpg',
          })),
        },
        1,
        12,
      ),
    ).toThrow()
    expect(() => parseProductPage({ ...response, items: [] }, 1, 12)).toThrow()
  })
  it('rejects invalid or duplicate dictionary keys', () => {
    expect(() =>
      parseFilters({
        ...filterFixture,
        brands: [filterFixture.brands[0], filterFixture.brands[0]],
      }),
    ).toThrow()
    expect(() =>
      parseFilters({ ...filterFixture, countries: [{ value: '../', label: 'Страна' }] }),
    ).toThrow()
  })
})

it('keeps rating, sort, page, size and category caches separate while reusing reordered parameters', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false, gcTime: Infinity } },
  })
  const request = vi.spyOn(api, 'request').mockImplementation(async (_path, options) => {
    if (options?.query?.get('page_size') !== '12')
      throw new ApiError('VALIDATION_ERROR', 'Размер страницы должен быть равен 12.', 422)
    return fixtureProductPage(
      options?.query ?? new URLSearchParams(),
      false,
      productFixtures,
      categoryFixture.items,
      (id) => ({ rating_average: id <= 13 ? 4 : 5, rating_count: 1 }),
    )
  })
  try {
    const first = await client.fetchQuery(productsQuery('sort=rating_desc&rating_min=4', 1, 12))
    expect(first.total).toBe(30)
    expect(first.items[0]?.id).toBe(14)
    expect(await client.fetchQuery(productsQuery('rating_min=4&sort=rating_desc', 1, 12))).toBe(
      first,
    )
    expect(request).toHaveBeenCalledTimes(1)
    const ascending = await client.fetchQuery(productsQuery('rating_min=4&sort=rating_asc', 1, 12))
    expect(ascending.items[0]?.id).toBe(1)
    const higher = await client.fetchQuery(productsQuery('rating_min=5&sort=rating_desc', 1, 12))
    expect(higher.total).toBe(17)
    const second = await client.fetchQuery(productsQuery('rating_min=4&sort=rating_desc', 2, 12))
    expect(second.page).toBe(2)
    expect(second.items[0]?.id).toBe(26)
    await expect(
      client.fetchQuery(productsQuery('rating_min=4&sort=rating_desc', 1, 6)),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(
      await client.fetchQuery(
        productsQuery('rating_min=4&sort=rating_desc&page=99&page_size=99', 1, 12),
      ),
    ).toBe(first)
    const category = await client.fetchQuery(
      productsQuery('rating_min=4&sort=rating_desc&category=cleansing', 1, 12),
    )
    expect(category.total).toBe(6)
    const country = await client.fetchQuery(
      productsQuery('rating_min=4&sort=rating_desc&country=JP', 1, 12),
    )
    expect(country.items.every((item) => item.country === 'Япония')).toBe(true)
    expect(country.total).toBeLessThan(first.total)
    expect(client.getQueryCache().findAll({ queryKey: ['catalog', 'products'] })).toHaveLength(7)
    expect(request).toHaveBeenCalledTimes(7)
  } finally {
    client.clear()
    request.mockRestore()
  }
})
