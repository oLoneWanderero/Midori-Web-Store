import { describe, expect, it } from 'vitest'
import { parseProductPage } from './catalog'
import { parseProductDetail } from './detail'
import type { ProductRating } from './rating'
import { fixtureProductDetail, fixtureProductPage } from '../../shared/api/testing/products'

const page = fixtureProductPage(new URLSearchParams())
const readers = [
  {
    name: 'catalog',
    product: page.items[0]!,
    read: (value: unknown): ProductRating =>
      parseProductPage({ ...page, items: [value], total: 1 }, 1, 12).items[0]!,
  },
  { name: 'detail', product: fixtureProductDetail('1')!, read: parseProductDetail },
]

describe.each(readers)('$name rating response', ({ product, read }) => {
  it.each([
    { rating_average: null, rating_count: 0 },
    { rating_average: 1, rating_count: 1 },
    { rating_average: 5, rating_count: 1 },
    { rating_average: 4.3, rating_count: 4 },
    { rating_average: 4.5, rating_count: 20 },
    { rating_average: 3.7, rating_count: 25 },
    { rating_average: 4, rating_count: Number.MAX_SAFE_INTEGER },
  ])('retains the server rating without coercion: %j', (rating) => {
    expect(read({ ...product, ...rating })).toMatchObject(rating)
  })

  it('accepts every tenth from 1 to 5 without binary floating point false rejections', () => {
    for (let tenths = 10; tenths <= 50; tenths += 1) {
      const rating = { rating_average: tenths / 10, rating_count: 25 }
      expect(read({ ...product, ...rating })).toMatchObject(rating)
    }
  })

  it.each([
    undefined,
    '4.3',
    true,
    false,
    0,
    0.9,
    5.1,
    NaN,
    Infinity,
    -Infinity,
    4.25,
    4.45,
    4.300000000000001,
    4.299999999999999,
    [],
    {},
  ])('rejects a malformed average instead of rounding it: %j', (rating_average) => {
    expect(() => read({ ...product, rating_average, rating_count: 4 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    )
  })

  it.each([undefined, null, '4', true, false, -1, 1.5, NaN, Infinity, -Infinity, 2 ** 53, [], {}])(
    'rejects an unsafe or nonnumeric count: %j',
    (rating_count) => {
      expect(() => read({ ...product, rating_average: 4.3, rating_count })).toThrowError(
        expect.objectContaining({ code: 'INVALID_RESPONSE' }),
      )
    },
  )

  it.each([
    { rating_average: null, rating_count: 1 },
    { rating_average: 4.3, rating_count: 0 },
  ])('rejects an inconsistent average/count pair: %j', (rating) => {
    expect(() => read({ ...product, ...rating })).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    )
  })

  it.each(['rating_average', 'rating_count'])('requires the own root key %s', (key) => {
    const missing: Record<string, unknown> = { ...product }
    delete missing[key]
    expect(() => read(missing)).toThrowError(expect.objectContaining({ code: 'INVALID_RESPONSE' }))
    const inherited: Record<string, unknown> = Object.assign(Object.create(product), missing)
    expect(() => read(inherited)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    )
  })
})

it('rejects the entire catalog page when a later product has an invalid rating', () => {
  const items = page.items.map((product, index) =>
    index === 1 ? { ...product, rating_average: 5, rating_count: 0 } : product,
  )
  expect(() => parseProductPage({ ...page, items }, 1, 12)).toThrowError(
    expect.objectContaining({ code: 'INVALID_RESPONSE' }),
  )
})

it('requires product aggregates even when a page or SKU contains those fields', () => {
  const rating = { rating_average: 4.3, rating_count: 25 }
  const summary: Record<string, unknown> = { ...page.items[0] }
  delete summary.rating_average
  delete summary.rating_count
  expect(() =>
    parseProductPage({ ...page, ...rating, items: [summary], total: 1 }, 1, 12),
  ).toThrowError(expect.objectContaining({ code: 'INVALID_RESPONSE' }))
  const detail = fixtureProductDetail('1')!
  const misplaced: Record<string, unknown> = { ...detail, sku: { ...detail.sku, ...rating } }
  delete misplaced.rating_average
  delete misplaced.rating_count
  expect(() => parseProductDetail(misplaced)).toThrowError(
    expect.objectContaining({ code: 'INVALID_RESPONSE' }),
  )
})
