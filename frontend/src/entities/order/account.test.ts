import { describe, expect, it } from 'vitest'
import {
  accountOrderQuery,
  accountOrdersQuery,
  canCancelAccountOrder,
  isAccountOrderId,
  parseAccountOrder,
  parseAccountOrderPage,
} from './account'

const summary = {
  id: 42,
  public_id: '30000000-0000-4000-8000-000000000001',
  status: 'READY',
  created_at: '2026-09-28T02:15:00Z',
  reserved_until: '2026-09-30T02:15:00Z',
  total_quantity: 1,
  total: '1305.00',
  currency: 'RUB',
}

const detail = {
  ...summary,
  items: [{ name: 'Витамин C Aki', quantity: 1, unit_price: '1305.00', line_total: '1305.00' }],
  customer_name: 'Анна Соколова',
  phone: '+7 (914) 123-45-67',
  email: 'anna@example.com',
  comment: null,
  payment_method: 'PAY_ON_PICKUP',
  fulfillment_method: 'PICKUP',
}

describe('account orders model', () => {
  it('parses a paginated order history and an owned order', () => {
    expect(
      parseAccountOrderPage({ items: [summary], total: 1, page: 1, page_size: 10 }, 1, 10).items[0],
    ).toEqual(summary)
    expect(parseAccountOrder(detail)).toEqual(detail)
    expect(isAccountOrderId('42')).toBe(true)
  })

  it('rejects inconsistent pagination and malformed private details', () => {
    expect(() =>
      parseAccountOrderPage({ items: [], total: 1, page: 1, page_size: 10 }, 1, 10),
    ).toThrow()
    expect(() =>
      parseAccountOrderPage({ items: [summary], total: 1, page: 2, page_size: 10 }, 1, 10),
    ).toThrow()
    expect(() => parseAccountOrder({ ...detail, phone: '12' })).toThrow()
    expect(() => parseAccountOrder({ ...detail, total: '100.00' })).toThrow()
    expect(isAccountOrderId('0')).toBe(false)
    expect(isAccountOrderId('not-an-id')).toBe(false)
  })

  it('accepts aggregate totals larger than a unit price', () => {
    const large = { ...summary, total: '989999999999010.01' }
    expect(
      parseAccountOrderPage({ items: [large], total: 1, page: 1, page_size: 10 }, 1, 10).items[0],
    ).toEqual(large)
  })

  it.each([
    ['NEW', true],
    ['ASSEMBLING', true],
    ['READY', true],
    ['COMPLETED', false],
    ['CANCELLED', false],
    ['EXPIRED', false],
  ] as const)('marks %s cancellation as %s', (status, expected) => {
    expect(canCancelAccountOrder({ status })).toBe(expected)
  })

  it('always refreshes private orders after returning to their pages', () => {
    expect(accountOrdersQuery(1)).toMatchObject({
      refetchOnMount: 'always',
      refetchOnWindowFocus: 'always',
    })
    expect(accountOrderQuery('42')).toMatchObject({
      refetchOnMount: 'always',
      refetchOnWindowFocus: 'always',
    })
  })
})
