import { describe, expect, it } from 'vitest'
import { parseFilters, parseProductPage } from './catalog'
import { filterFixture, fixtureProductPage } from '../../shared/api/testing/products'

describe('catalog response validation', () => {
  it('reads filter dictionaries and a paginated response', () => {
    expect(parseFilters(filterFixture)).toEqual(filterFixture)
    expect(
      parseProductPage(fixtureProductPage(new URLSearchParams('page=2&page_size=12')), 2, 12).items,
    ).toHaveLength(12)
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
