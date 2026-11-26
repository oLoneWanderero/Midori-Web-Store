import { describe, expect, it } from 'vitest'
import {
  categorySearch,
  priceValue,
  ratingValue,
  readCatalogParams,
  writeCatalogParams,
} from './params'

describe('catalog URL parameters', () => {
  it('normalizes prices within the PostgreSQL numeric range', () => {
    expect(priceValue('9999999999,99')).toBe('9999999999.99')
    expect(priceValue('10000000000')).toBeUndefined()
  })
  it('round-trips a complete search with normalized prices', () => {
    const value = readCatalogParams(
      new URLSearchParams(
        'q= Чай &brand=aki&country=JP&price_min=10,5&price_max=1200&in_stock=true&sort=price_desc&page=3',
      ),
    )
    expect(value).toMatchObject({ q: 'Чай', price_min: '10.50', price_max: '1200.00', page: 3 })
    expect(readCatalogParams(writeCatalogParams(value))).toEqual(value)
    expect(categorySearch(writeCatalogParams(value))).not.toContain('page=')
    expect(categorySearch(writeCatalogParams(value))).toContain('brand=aki')
  })
  it('removes invalid filters, reversed prices and invalid pagination', () => {
    const value = readCatalogParams(
      new URLSearchParams(
        'brand=../bad&country=no&price_min=90&price_max=10&sort=invalid&page=-3&in_stock=false',
      ),
    )
    expect(writeCatalogParams(value).toString()).toBe('')
    expect(priceValue('1e3')).toBeUndefined()
    expect(priceValue('-1')).toBeUndefined()
    expect(priceValue('1.001')).toBeUndefined()
    expect(priceValue('0')).toBe('0.00')
  })

  it.each(['1', '2', '3', '4', '4.5', '5', '4.2'])(
    'retains a valid minimum rating: %s',
    (value) => {
      const params = readCatalogParams(new URLSearchParams(`rating_min=${value}&sort=rating_desc`))
      expect(params).toMatchObject({ rating_min: value, sort: 'rating_desc' })
      expect(readCatalogParams(writeCatalogParams(params))).toEqual(params)
    },
  )

  it('normalizes whole decimal thresholds and retains both new sort values', () => {
    expect(ratingValue('4.0')).toBe('4')
    expect(ratingValue('5.0')).toBe('5')
    for (const sort of ['rating_asc', 'rating_desc']) {
      const params = readCatalogParams(new URLSearchParams(`rating_min=4.0&sort=${sort}`))
      expect(writeCatalogParams(params).toString()).toBe(`rating_min=4&sort=${sort}`)
    }
  })

  it.each(['', '0', '5.1', '4.25', ' 4', '4,5', '4e0', 'NaN', '04'])(
    'does not send an invalid threshold: %j',
    (value) => {
      const params = readCatalogParams(new URLSearchParams({ rating_min: value }))
      expect(params.rating_min).toBe('')
      expect(writeCatalogParams(params).has('rating_min')).toBe(false)
    },
  )

  it('round-trips every allowed tenth and preserves rating conditions on category changes', () => {
    for (let tenths = 10; tenths <= 50; tenths += 1) {
      const value = String(tenths / 10)
      const search = new URLSearchParams({
        q: 'Пенка',
        brand: 'aki',
        country: 'JP',
        price_min: '100.00',
        price_max: '200.00',
        rating_min: tenths % 10 === 0 ? `${value}.0` : value,
        in_stock: 'true',
        sort: 'rating_asc',
        page: '2',
      })
      const params = readCatalogParams(search)
      expect(params.rating_min).toBe(value)
      expect(readCatalogParams(writeCatalogParams(params))).toEqual(params)
      const category = new URLSearchParams(categorySearch(search).slice(1))
      expect(category.get('rating_min')).toBe(value)
      expect(category.get('sort')).toBe('rating_asc')
      expect(category.get('q')).toBe('Пенка')
      expect(category.get('in_stock')).toBe('true')
      expect(category.has('page')).toBe(false)
    }
  })

  it.each([
    'rating_min=4.5&rating_min=1',
    'rating_min=4.5&rating_min=4.5',
    'sort=rating_desc&sort=rating_asc',
    'sort=rating_desc&sort=rating_desc',
  ])('removes ambiguous repeated rating parameters: %s', (query) => {
    const params = readCatalogParams(new URLSearchParams(`${query}&q=Пенка&country=JP&page=2`))
    expect(params).toMatchObject({
      rating_min: '',
      sort: 'name_asc',
      q: 'Пенка',
      country: 'JP',
      page: 2,
    })
    expect(writeCatalogParams(params).getAll('rating_min')).toEqual([])
    expect(writeCatalogParams(params).getAll('sort')).toEqual([])
  })
})
