import { describe, expect, it } from 'vitest'
import { readStaffOrdersPage, readStaffOrderStatus, staffOrdersSearch } from './order-list-params'

describe('staff order list parameters', () => {
  it('normalizes supported filters and valid pages', () => {
    expect(readStaffOrderStatus('ready')).toBe('READY')
    expect(readStaffOrderStatus('ASSEMBLING')).toBe('ASSEMBLING')
    expect(readStaffOrdersPage('3')).toBe(3)
    expect(staffOrdersSearch(3, 'READY')).toBe('?status=ready&page=3')
  })

  it('falls back safely for unknown values', () => {
    expect(readStaffOrderStatus('deleted')).toBeUndefined()
    expect(readStaffOrdersPage('0')).toBe(1)
    expect(readStaffOrdersPage('1.5')).toBe(1)
    expect(staffOrdersSearch(1)).toBe('')
  })
})
