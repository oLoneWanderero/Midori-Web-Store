import { describe, expect, it } from 'vitest'
import { reviewCommentLength, reviewFormSchema, reviewInputFromForm } from './form-model'

describe('review form validation', () => {
  it.each(['1', '2', '3', '4', '5'])('accepts rating %s without a comment', (rating) => {
    expect(reviewInputFromForm({ rating, comment: ' \r\n ' })).toEqual({
      rating: Number(rating),
      comment: null,
    })
  })
  it.each(['', '0', '6', '4.5', '1.0', '01', ' 5', true, 5, null])(
    'rejects an absent or invalid radio value %j',
    (rating) => {
      expect(reviewFormSchema.safeParse({ rating, comment: '' }).success).toBe(false)
    },
  )
  it('normalizes text before counting Unicode code points', () => {
    const comment = '\u001c\u0085🍵\r\n' + '🍵'.repeat(1998) + '\u3000'
    expect(reviewCommentLength(comment)).toBe(2000)
    expect(reviewInputFromForm({ rating: '5', comment }).comment).toBe('🍵\n' + '🍵'.repeat(1998))
    expect(reviewFormSchema.safeParse({ rating: '5', comment: '🍵'.repeat(2001) }).success).toBe(
      false,
    )
    expect(reviewInputFromForm({ rating: '5', comment: '\ufeffтекст\ufeff' }).comment).toBe(
      '\ufeffтекст\ufeff',
    )
  })
  it.each(['a\0b', '\uD800', '\uDFFF'])('rejects invalid Unicode %j', (comment) => {
    expect(reviewFormSchema.safeParse({ rating: '5', comment }).success).toBe(false)
  })
})
