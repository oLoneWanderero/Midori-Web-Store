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
    expect(() =>
      parseProductDetail({ ...fixture, sku: { ...fixture.sku, sku: 'invalid code' } }),
    ).toThrow()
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
})
