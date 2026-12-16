import { describe, expect, it } from 'vitest'
import {
  parseAdminReview,
  parseOwnReview,
  parseOwnReviewEnvelope,
  parsePublicReview,
  parseReviewPage,
} from './parse'
import { normalizeReviewText, reviewCreateBody, reviewHideReason } from './validation'

const publicReview = {
  id: 41,
  rating: 5,
  comment: null,
  author_name: 'Анна',
  created_at: '2026-11-12T04:00:00Z',
  updated_at: '2026-11-12T04:00:00.123456+00:00',
}
const ownReview = {
  ...publicReview,
  product_id: 7,
  version: 2,
  is_hidden: true,
  hidden_reason: 'Причина',
}
const adminReview = {
  ...ownReview,
  author_id: 12,
  product_name: 'Чай',
  product_slug: '7',
  hidden_at: publicReview.created_at,
  hidden_by: 3,
}

describe('review response contracts', () => {
  it('keeps separate DTO fields and literal text without copying private metadata', () => {
    const text = '<script>alert("чай")</script>\n**Текст**'
    expect(
      parsePublicReview({ ...adminReview, comment: text, email: 'private@example.com' }),
    ).toEqual({ ...publicReview, comment: text })
    expect(parseOwnReview(adminReview)).toEqual(ownReview)
    expect(parseAdminReview(adminReview)).toEqual(adminReview)
    expect(parseOwnReviewEnvelope({ review: null })).toBeNull()
    expect(() => parseOwnReviewEnvelope({})).toThrow(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    )
  })

  it.each([
    { id: 0 },
    { id: Number.MAX_SAFE_INTEGER + 1 },
    { id: true },
    { rating: '5' },
    { rating: false },
    { rating: 0 },
    { rating: 6 },
    { rating: 4.5 },
    { comment: undefined },
    { comment: '' },
    { comment: '🍵'.repeat(2001) },
    { comment: '\uD800' },
    { comment: 'a\0b' },
    { author_name: 'А' },
    { created_at: '2026-11-12' },
    { created_at: '2026-02-30T00:00:00Z' },
    { updated_at: '2026-11-12T24:00:00Z' },
    { updated_at: 'invalid' },
  ])('rejects malformed public data: %j', (changes) => {
    expect(() => parsePublicReview({ ...publicReview, ...changes })).toThrow(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    )
  })

  it('accepts scalar Unicode limits and explicit nulls', () => {
    expect(parsePublicReview({ ...publicReview, comment: '🍵'.repeat(2000) }).comment).toHaveLength(
      4000,
    )
    expect(
      parseOwnReview({ ...ownReview, is_hidden: false, hidden_reason: null }).hidden_reason,
    ).toBeNull()
    expect(
      parseAdminReview({
        ...adminReview,
        is_hidden: false,
        hidden_reason: null,
        hidden_at: null,
        hidden_by: null,
      }).is_hidden,
    ).toBe(false)
  })

  it.each([
    { version: '2' },
    { version: 0 },
    { product_id: false },
    { is_hidden: 'true' },
    { hidden_reason: null },
    { hidden_reason: '🍵'.repeat(501) },
    { hidden_at: null },
    { hidden_by: undefined },
    { hidden_by: true },
    { author_id: 0 },
    { product_slug: '../7' },
    { product_name: '' },
  ])('rejects inconsistent personal/admin data: %j', (changes) => {
    expect(() => parseAdminReview({ ...adminReview, ...changes })).toThrow()
  })

  it('validates the entire page and preserves totals on pages past the end', () => {
    const page = { items: [publicReview], total: 1, page: 1, page_size: 10 }
    expect(parseReviewPage(page, parsePublicReview, 1, 10).total).toBe(1)
    expect(parseReviewPage({ ...page, items: [], page: 3 }, parsePublicReview, 3, 10).total).toBe(1)
    for (const changes of [
      { total: -1 },
      { total: 1.5 },
      { page: 2 },
      { page_size: 100 },
      { items: [] },
      { total: 2, items: [publicReview, publicReview] },
      { items: [null] },
    ]) {
      expect(() => parseReviewPage({ ...page, ...changes }, parsePublicReview, 1, 10)).toThrow()
    }
  })
})

describe('review input normalization', () => {
  it('matches Python whitespace and line ending rules while preserving the BOM and inner spaces', () => {
    expect(normalizeReviewText('\u001c\u0085 🍵\r\nдве  строки\r\u3000')).toBe('🍵\nдве  строки')
    expect(normalizeReviewText('\ufeffтекст\ufeff')).toBe('\ufeffтекст\ufeff')
    expect(reviewCreateBody({ rating: 5, comment: ' \n ' })).toEqual({ rating: 5, comment: null })
    expect(reviewCreateBody({ rating: 4 })).toEqual({ rating: 4 })
    expect(
      reviewCreateBody({ rating: 5, comment: ' 🍵'.trim().repeat(2000) }).comment,
    ).toHaveLength(4000)
    expect(reviewHideReason('  ' + '🍵'.repeat(500) + '\r\n')).toBe('🍵'.repeat(500))
  })

  it.each(['a\0b', '\uDFFF', '🍵'.repeat(2001)])('rejects invalid comment %j', (comment) => {
    expect(() => reviewCreateBody({ rating: 5, comment })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    )
  })
  it.each(['аб', ' \n ', '🍵'.repeat(501), 'a\0b'])('rejects invalid reason %j', (reason) => {
    expect(() => reviewHideReason(reason)).toThrow()
  })
})
