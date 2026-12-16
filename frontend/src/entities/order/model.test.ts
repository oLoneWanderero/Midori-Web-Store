import { describe, expect, it } from 'vitest'
import { isPublicOrderId, parsePublicOrder, publicOrderQuery } from './model'

const order = {
  public_id: '30000000-0000-4000-8000-000000000001',
  status: 'NEW',
  created_at: '2026-09-28T02:15:00Z',
  reserved_until: '2026-09-29T02:15:00Z',
  items: [
    { name: 'Матча Yama', quantity: 2, unit_price: '255.00', line_total: '510.00' },
    { name: 'Витамин C Aki', quantity: 1, unit_price: '1305.00', line_total: '1305.00' },
  ],
  total_quantity: 3,
  total: '1815.00',
  currency: 'RUB',
}

describe('public order model', () => {
  it('keeps only public tracking fields', () => {
    expect(
      parsePublicOrder({
        ...order,
        customer_name: 'Скрытое имя',
        phone: '+7 999 000-00-00',
        email: 'private@example.com',
        comment: 'private comment',
        items: order.items.map((item) => ({ ...item, sku_id: 21, internal_cost: '1.00' })),
      }),
    ).toEqual(order)
  })

  it('supports every public status and a completed reservation', () => {
    for (const status of ['NEW', 'ASSEMBLING', 'READY', 'COMPLETED', 'CANCELLED', 'EXPIRED']) {
      expect(
        parsePublicOrder({
          ...order,
          status,
          reserved_until: status === 'COMPLETED' ? null : order.reserved_until,
        }).status,
      ).toBe(status)
    }
  })

  it('rejects malformed identifiers, timestamps, money and totals', () => {
    expect(isPublicOrderId(order.public_id)).toBe(true)
    expect(isPublicOrderId('not-an-order')).toBe(false)
    expect(() => parsePublicOrder({ ...order, public_id: 'not-an-order' })).toThrow(
      'Не удалось прочитать данные заказа.',
    )
    expect(() => parsePublicOrder({ ...order, created_at: '2026-09-28' })).toThrow()
    expect(() => parsePublicOrder({ ...order, total: 1815 })).toThrow()
    expect(() => parsePublicOrder({ ...order, total_quantity: 2 })).toThrow()
    expect(() => parsePublicOrder({ ...order, total: '1814.00' })).toThrow()
    expect(() =>
      parsePublicOrder({
        ...order,
        items: [{ ...order.items[0], line_total: '509.00' }, order.items[1]],
      }),
    ).toThrow()
  })

  it('always refreshes a public order after returning to its page', () => {
    expect(publicOrderQuery(order.public_id)).toMatchObject({
      refetchOnMount: 'always',
      refetchOnWindowFocus: 'always',
    })
  })

  it('checks large aggregate amounts without floating point rounding', () => {
    const large = {
      ...order,
      items: Array.from({ length: 1000 }, () => ({
        name: 'Товар',
        quantity: 99,
        unit_price: '9999999999.99',
        line_total: '989999999999.01',
      })),
      total_quantity: 99000,
      total: '989999999999010.00',
    }
    expect(parsePublicOrder(large).total).toBe(large.total)
    expect(() => parsePublicOrder({ ...large, total: '989999999999010.01' })).toThrow()
  })
})
