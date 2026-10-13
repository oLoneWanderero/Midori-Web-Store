import { describe, expect, it } from 'vitest'
import { parseStaffCatalogOptions, parseStaffProduct, parseStaffProductPage } from './staff'

const product = {
  id: 31,
  name: 'Крем Sora',
  slug: 'cream-sora',
  description: 'Крем для ухода.',
  category_id: 4,
  brand_id: 3,
  country_of_origin: 'Япония',
  manufacturer: 'Sora Goods',
  ingredients: 'Вода, глицерин.',
  status: 'DRAFT',
  updated_at: '2026-09-29T01:00:00Z',
  sku: {
    id: 311,
    sku: 'MID-031',
    barcode: null,
    net_quantity: '50',
    net_unit: 'ML',
    price: '550.00',
    is_active: true,
  },
  images: [
    { id: 311, url: '/images/product-placeholder.svg', alt: 'Крем', position: 0, is_primary: true },
  ],
}

describe('staff product model', () => {
  it('accepts incomplete text fields in a server draft', () => {
    const parsed = parseStaffProduct({
      ...product,
      description: '',
      manufacturer: '',
      ingredients: '',
      images: [],
    })
    expect(parsed.description).toBe('')
    expect(parsed.images).toEqual([])
    expect(() => parseStaffProduct({ ...product, description: null })).toThrow()
  })

  it('parses a single-SKU product and orders its images', () => {
    const parsed = parseStaffProduct({
      ...product,
      images: [
        { ...product.images[0], position: 1 },
        {
          id: 312,
          url: '/images/product-placeholder.svg',
          alt: '',
          position: 0,
          is_primary: false,
        },
      ],
    })
    expect(parsed.sku.sku).toBe('MID-031')
    expect(parsed.images.map((image) => image.id)).toEqual([312, 311])
  })

  it('rejects malformed prices, units and multiple primary images', () => {
    expect(() => parseStaffProduct({ ...product, sku: { ...product.sku, price: '550' } })).toThrow()
    expect(() =>
      parseStaffProduct({ ...product, sku: { ...product.sku, net_unit: 'BOX' } }),
    ).toThrow()
    expect(() =>
      parseStaffProduct({
        ...product,
        images: [product.images[0], { ...product.images[0], id: 312 }],
      }),
    ).toThrow()
  })

  it('validates list pagination and catalog options', () => {
    const summary = {
      id: 31,
      name: 'Крем Sora',
      slug: 'cream-sora',
      status: 'DRAFT',
      category_name: 'Уход за телом',
      brand_name: 'Sora',
      sku: 'MID-031',
      price: '550.00',
      image_url: null,
      updated_at: '2026-09-29T01:00:00Z',
    }
    expect(
      parseStaffProductPage({ items: [summary], total: 1, page: 1, page_size: 10 }, 1, 10).items[0]
        ?.status,
    ).toBe('DRAFT')
    expect(() =>
      parseStaffProductPage({ items: [], total: 1, page: 1, page_size: 10 }, 1, 10),
    ).toThrow()
    expect(
      parseStaffCatalogOptions({
        categories: [{ id: 1, name: 'Уход', is_active: true }],
        brands: [{ id: 1, name: 'Aki', is_active: true }],
      }).brands[0]?.name,
    ).toBe('Aki')
  })
})
