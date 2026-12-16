import { describe, expect, it } from 'vitest'
import { formatOrderDateTime, formatOrderMoney } from './presentation'

describe('order date and time presentation', () => {
  it('converts the timestamp to the selected zone and names that zone', () => {
    const value = '2026-09-29T02:15:00Z'
    expect(formatOrderDateTime(value, 'UTC')).toMatch(/02:15 UTC/)
    expect(formatOrderDateTime(value, 'Asia/Sakhalin')).toMatch(/13:15 GMT\+11/)
  })
})

describe('order money presentation', () => {
  it('preserves kopecks in both ordinary prices and large order totals', () => {
    expect(formatOrderMoney('255.01')).toBe('255,01\u00a0₽')
    expect(formatOrderMoney('989999999999010.01')).toBe(
      '989\u00a0999\u00a0999\u00a0999\u00a0010,01\u00a0₽',
    )
  })
})
