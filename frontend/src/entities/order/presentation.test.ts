import { describe, expect, it } from 'vitest'
import { formatOrderDateTime } from './presentation'

describe('order date and time presentation', () => {
  it('converts the timestamp to the selected zone and names that zone', () => {
    const value = '2026-09-29T02:15:00Z'
    expect(formatOrderDateTime(value, 'UTC')).toMatch(/02:15 UTC/)
    expect(formatOrderDateTime(value, 'Asia/Sakhalin')).toMatch(/13:15 GMT\+11/)
  })
})
