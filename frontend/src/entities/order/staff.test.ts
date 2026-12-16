import { describe, expect, it, vi } from 'vitest'
import {
  canRunStaffOrderCommand,
  isStaffOrderId,
  parseStaffOrder,
  parseStaffOrderPage,
  runStaffOrderCommand,
  staffOrderCommandResultStatus,
  staffOrderQuery,
  staffOrdersQuery,
} from './staff'

const summary = {
  id: 42,
  public_id: '50000000-0000-4000-8000-000000000042',
  status: 'READY',
  created_at: '2026-09-28T02:15:00Z',
  reserved_until: '2026-09-30T02:15:00Z',
  total_quantity: 1,
  total: '1305.00',
  currency: 'RUB',
}

const detail = {
  ...summary,
  customer_name: 'Анна Соколова',
  phone: '+7 (914) 123-45-67',
  email: 'anna@example.com',
  comment: 'Позвоните перед выдачей',
  payment_method: 'PAY_ON_PICKUP',
  fulfillment_method: 'PICKUP',
  items: [
    {
      sku_id: 161,
      article: 'MID-016',
      name: 'Витамин C Aki',
      quantity: 1,
      unit_price: '1305.00',
      line_total: '1305.00',
    },
  ],
  history: [
    {
      id: 1,
      status: 'NEW',
      created_at: '2026-09-28T02:15:00Z',
      actor_type: 'CUSTOMER',
      actor_name: 'Анна Соколова',
    },
    {
      id: 2,
      status: 'READY',
      created_at: '2026-09-28T04:15:00Z',
      actor_type: 'STAFF',
      actor_name: 'Ирина Морозова',
    },
  ],
}

describe('staff orders model', () => {
  it('uses server action restrictions without requiring them from development fixtures', () => {
    const order = parseStaffOrder({ ...detail, available_actions: [] })
    expect(order.available_actions).toEqual([])
    expect(canRunStaffOrderCommand('READY', 'complete', order.available_actions)).toBe(false)
    expect(canRunStaffOrderCommand('READY', 'cancel', ['complete'])).toBe(false)
    expect(() => parseStaffOrder({ ...detail, available_actions: ['start-assembling'] })).toThrow()
    expect(() =>
      parseStaffOrder({ ...detail, available_actions: ['complete', 'complete'] }),
    ).toThrow()
  })

  it('accepts aggregate totals larger than a unit price', () => {
    const large = { ...summary, total: '989999999999010.01' }
    expect(
      parseStaffOrderPage({ items: [large], total: 1, page: 1, page_size: 10 }, 1, 10).items[0],
    ).toEqual(large)
  })
  it('parses a consistent page and refreshes operational data', () => {
    expect(
      parseStaffOrderPage({ items: [summary], total: 1, page: 1, page_size: 10 }, 1, 10).items[0],
    ).toEqual(summary)
    expect(staffOrdersQuery(1, 'READY')).toMatchObject({
      refetchOnMount: 'always',
      refetchOnWindowFocus: 'always',
    })
  })

  it('parses operational details and chronological status history', () => {
    expect(parseStaffOrder(detail)).toEqual(detail)
    expect(isStaffOrderId('42')).toBe(true)
    expect(staffOrderQuery('42')).toMatchObject({
      refetchOnMount: 'always',
      refetchOnWindowFocus: 'always',
    })
  })

  it('exposes only commands allowed by the current status', () => {
    expect(canRunStaffOrderCommand('NEW', 'start-assembling')).toBe(true)
    expect(canRunStaffOrderCommand('NEW', 'cancel')).toBe(true)
    expect(canRunStaffOrderCommand('ASSEMBLING', 'mark-ready')).toBe(true)
    expect(canRunStaffOrderCommand('READY', 'complete')).toBe(true)
    expect(canRunStaffOrderCommand('COMPLETED', 'cancel')).toBe(false)
    expect(canRunStaffOrderCommand('CANCELLED', 'start-assembling')).toBe(false)
    expect(staffOrderCommandResultStatus('mark-ready')).toBe('READY')
  })

  it('rejects a command response with an unexpected resulting status', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(detail))
    vi.stubGlobal('fetch', fetchMock)
    document.cookie = 'csrf_token=test-token; Path=/'
    await expect(runStaffOrderCommand('42', 'complete')).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/api/v1/staff/orders/42/complete' }),
      expect.objectContaining({ method: 'POST' }),
    )
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })

  it('rejects malformed rows and inconsistent pagination', () => {
    expect(() =>
      parseStaffOrderPage({ items: [], total: 1, page: 1, page_size: 10 }, 1, 10),
    ).toThrow()
    expect(() =>
      parseStaffOrderPage(
        { items: [{ ...summary, status: 'UNKNOWN' }], total: 1, page: 1, page_size: 10 },
        1,
        10,
      ),
    ).toThrow()
    expect(() =>
      parseStaffOrderPage({ items: [summary, summary], total: 2, page: 1, page_size: 10 }, 1, 10),
    ).toThrow()
    expect(() => parseStaffOrder({ ...detail, history: [...detail.history].reverse() })).toThrow()
    expect(() =>
      parseStaffOrder({
        ...detail,
        history: detail.history.map((entry) => ({ ...entry, status: 'NEW' })),
      }),
    ).toThrow()
    expect(() =>
      parseStaffOrder({ ...detail, items: [{ ...detail.items[0], sku_id: 0 }] }),
    ).toThrow()
    expect(isStaffOrderId('0')).toBe(false)
  })
})
