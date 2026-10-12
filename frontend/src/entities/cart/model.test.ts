import { describe, expect, it } from 'vitest'
import { parseCart } from './model'

const cart = {
  items: [
    {
      sku_id: 11,
      product_slug: 'green-tea-aki-1',
      name: 'Чай зелёный Aki',
      image_url: '/images/products/tea.jpg',
      quantity: 2,
      unit_price: '180.00',
      line_total: '360.00',
      available: true,
    },
  ],
  total_quantity: 2,
  total: '360.00',
  currency: 'RUB',
}

describe('cart response', () => {
  it('accepts a consistent cart', () => {
    expect(parseCart(cart)).toEqual(cart)
  })

  it('accepts totals larger than the maximum unit price', () => {
    const expensiveCart = {
      ...cart,
      items: [{ ...cart.items[0], unit_price: '9999999999.99', line_total: '19999999999.98' }],
      total: '19999999999.98',
    }
    expect(parseCart(expensiveCart)).toEqual(expensiveCart)
  })

  it.each([
    { ...cart, total_quantity: 3 },
    { ...cart, items: [{ ...cart.items[0], quantity: 0 }] },
    { ...cart, items: [{ ...cart.items[0], image_url: 'http://example.com/private.jpg' }] },
    { ...cart, total: '360' },
    { ...cart, currency: 'USD' },
    { ...cart, items: [{ ...cart.items[0], unit_price: '-1.00' }] },
    { ...cart, items: [cart.items[0], cart.items[0]] },
  ])('rejects malformed or inconsistent data', (value) => {
    expect(() => parseCart(value)).toThrow()
  })
})
