import { expect, it } from 'vitest'
import { categoryFixture } from './categories'
import { fixtureProductPage, productFixtures } from './products'

const raw = new Map<number, number | null>([
  [1, 4.45],
  [2, 4.5],
  [3, null],
  [4, 4.5],
  [5, 3],
])
const count = new Map([
  [1, 20],
  [2, 2],
  [3, 0],
  [4, 4],
  [5, 1],
])
const source = productFixtures.slice(0, 5)
const page = (query: string) =>
  fixtureProductPage(
    new URLSearchParams(query),
    false,
    source,
    categoryFixture.items,
    (id) => ({
      rating_average: raw.get(id) === null ? null : Math.round(raw.get(id)! * 10) / 10,
      rating_count: count.get(id)!,
    }),
    (id) => raw.get(id)!,
  )

it('filters by the raw average before total and pagination, excluding unrated products', () => {
  const result = page('rating_min=4.5&sort=rating_desc&page_size=1&page=2')
  expect(result).toMatchObject({ total: 2, page: 2, page_size: 1 })
  expect(result.items.map((item) => item.id)).toEqual([4])
  expect(page('rating_min=4.5&page=10').items).toEqual([])
  expect(page('rating_min=5').total).toBe(0)
})

it.each([
  ['rating_asc', [5, 1, 2, 4, 3]],
  ['rating_desc', [2, 4, 1, 5, 3]],
] as const)('uses raw means, stable IDs and an unrated tail for %s', (sort, expected) => {
  const result = page(`sort=${sort}`)
  expect(result.items.map((item) => item.id)).toEqual(expected)
  expect(
    result.items
      .filter((item) => item.id === 1 || item.id === 2)
      .map((item) => item.rating_average),
  ).toEqual([4.5, 4.5])
})

it('combines the minimum with existing filters and permits a minimum of one', () => {
  expect(
    page(
      `rating_min=1&brand=${source[0]!.brand_slug}&country=${source[0]!.country_code}&q=${source[0]!.name}`,
    ).items.map((item) => item.id),
  ).toEqual([1])
  expect(page('rating_min=1').total).toBe(4)
  expect(page('').total).toBe(5)
})
