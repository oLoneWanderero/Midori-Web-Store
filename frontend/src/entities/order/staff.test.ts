import { describe, expect, it } from 'vitest'
import { parseStaffOrderPage, staffOrdersQuery } from './staff'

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

describe('staff orders model', () => {
  it('parses a consistent page and refreshes operational data', () => {
    expect(parseStaffOrderPage({ items: [summary], total: 1, page: 1, page_size: 10 }, 1, 10).items[0]).toEqual(summary)
    expect(staffOrdersQuery(1, 'READY')).toMatchObject({ refetchOnMount: 'always', refetchOnWindowFocus: 'always' })
  })

  it('rejects malformed rows and inconsistent pagination', () => {
    expect(() => parseStaffOrderPage({ items: [], total: 1, page: 1, page_size: 10 }, 1, 10)).toThrow()
    expect(() => parseStaffOrderPage({ items: [{ ...summary, status: 'UNKNOWN' }], total: 1, page: 1, page_size: 10 }, 1, 10)).toThrow()
    expect(() => parseStaffOrderPage({ items: [summary, summary], total: 2, page: 1, page_size: 10 }, 1, 10)).toThrow()
  })
})
