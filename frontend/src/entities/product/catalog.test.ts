import { describe, expect, it } from 'vitest'
import { parseFilters, parseProductPage } from './catalog'
import { filterFixture, fixtureProductPage } from '../../shared/api/testing/products'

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
