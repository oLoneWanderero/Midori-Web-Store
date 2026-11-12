import { describe, expect, it } from 'vitest'
import {
  adminReviewFilterSchema,
  readAdminReviewParams,
  reviewModerationSchema,
  writeAdminReviewParams,
} from './admin-model'

describe('review moderation filters and reason', () => {
  it('keeps false distinct from no filter and normalizes numeric URL parameters', () => {
    const params = readAdminReviewParams(
      new URLSearchParams('page=0002&product_id=0007&is_hidden=false&unknown=1'),
    )
    expect(params).toEqual({ page: 2, productId: 7, isHidden: false })
    expect(writeAdminReviewParams(params).toString()).toBe('product_id=7&is_hidden=false&page=2')
    expect(readAdminReviewParams(new URLSearchParams())).toEqual({ page: 1 })
    expect(writeAdminReviewParams({ page: 1 }).toString()).toBe('')
  })
  it.each(['-1', '0', '1.5', '1e2', '9007199254740992', 'true', '1&page=2'])(
    'rejects invalid or duplicate page %s',
    (page) => {
      expect(readAdminReviewParams(new URLSearchParams(`page=${page}`)).page).toBe(1)
    },
  )
  it.each(['true', 'TRUE', 'yes', '1', 'false&is_hidden=true'])(
    'does not coerce hidden value %s',
    (value) => {
      const result = readAdminReviewParams(new URLSearchParams(`is_hidden=${value}`))
      expect(result.isHidden).toBe(value === 'true' ? true : undefined)
    },
  )
  it('validates filter input and Unicode limits after normalization', () => {
    expect(adminReviewFilterSchema.safeParse({ product: '1e2', visibility: 'all' }).success).toBe(
      false,
    )
    expect(adminReviewFilterSchema.safeParse({ product: '', visibility: 'all' }).success).toBe(true)
    expect(
      reviewModerationSchema.safeParse({ reason: ' \r\n' + '🍵'.repeat(500) + '\u3000' }).success,
    ).toBe(true)
    for (const reason of ['аб', '', '🍵'.repeat(501), 'abc\0', '\uD800abc'])
      expect(reviewModerationSchema.safeParse({ reason }).success).toBe(false)
  })
})
