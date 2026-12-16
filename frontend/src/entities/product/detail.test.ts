import { describe, expect, it } from 'vitest'
import { fixtureProductDetail, productFixtures } from '../../shared/api/testing/products'
import { parseProductDetail } from './detail'

describe('product detail response validation', () => {
  it('reads a product and keeps the product and its sale unit separate', () => {
    const fixture = fixtureProductDetail(productFixtures[0]!.slug)!
    const result = parseProductDetail({ ...fixture, images: [...fixture.images].reverse() })
    expect(result.slug).toBe(productFixtures[0]!.slug)
    expect(result.images[0]?.is_primary).toBe(true)
    expect(result.sku.sku).not.toBe(result.slug)
  })

  it('rejects invalid SKU data, package units, and multiple primary images', () => {
    const fixture = fixtureProductDetail(productFixtures[1]!.slug)!
    expect(() => parseProductDetail({ ...fixture, sku: { ...fixture.sku, sku: ' ' } })).toThrow()
    expect(() =>
      parseProductDetail({ ...fixture, sku: { ...fixture.sku, net_unit: 'BOX' } }),
    ).toThrow()
    expect(() =>
      parseProductDetail({
        ...fixture,
        images: [fixture.images[0], { ...fixture.images[0]!, id: 999, is_primary: true }],
      }),
    ).toThrow()
  })

  it('rejects insecure image addresses and duplicate characteristic labels', () => {
    const fixture = fixtureProductDetail(productFixtures[2]!.slug)!
    expect(() =>
      parseProductDetail({
        ...fixture,
        images: fixture.images.map((image) => ({ ...image, url: 'http://example.com/image.jpg' })),
      }),
    ).toThrow()
    expect(() =>
      parseProductDetail({
        ...fixture,
        characteristics: [fixture.characteristics[0], fixture.characteristics[0]],
      }),
    ).toThrow()
  })

  it('reads optional empty metadata and vendor articles within database numeric limits', () => {
    const fixture = fixtureProductDetail(productFixtures[0]!.slug)!
    const result = parseProductDetail({
      ...fixture,
      manufacturer: '',
      description: '',
      ingredients: '',
      images: [],
      characteristics: [],
      sku: {
        ...fixture.sku,
        sku: 'aki_001 / 30',
        price: '9999999999.99',
        net_quantity: '99999999.999',
      },
    })
    expect(result.images).toEqual([])
    expect(result.sku.price).toBe('9999999999.99')
    expect(result.sku.net_quantity).toBe('99999999.999')
    expect(result.sku.sku).toBe('aki_001 / 30')
  })

  it('rejects money and package quantities outside database limits', () => {
    const fixture = fixtureProductDetail(productFixtures[0]!.slug)!
    for (const change of [
      { price: '10000000000.00' },
      { net_quantity: '100000000.000' },
      { net_quantity: '0.000' },
      { sku: 'x'.repeat(101) },
    ]) {
      expect(() => parseProductDetail({ ...fixture, sku: { ...fixture.sku, ...change } })).toThrow()
    }
  })

  it('rejects invalid purchase limits and inconsistent availability', () => {
    const fixture = fixtureProductDetail(productFixtures[1]!.slug)!
    for (const max_quantity of [-1, 100, 1.5, '3', undefined, 0]) {
      expect(() =>
        parseProductDetail({ ...fixture, sku: { ...fixture.sku, max_quantity } }),
      ).toThrow()
    }
    const detail = parseProductDetail({ ...fixture, sku: { ...fixture.sku, max_quantity: 3 } })
    expect(detail.sku.max_quantity).toBe(3)
  })
})
