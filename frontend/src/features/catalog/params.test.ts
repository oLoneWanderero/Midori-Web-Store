import { describe, expect, it } from 'vitest'
import { categorySearch, priceValue, readCatalogParams, writeCatalogParams } from './params'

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
})
