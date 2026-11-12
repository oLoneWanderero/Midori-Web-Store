import { ApiError } from '../../shared/api/errors'
import type { ReviewCreateInput, ReviewPagination, ReviewRating } from './model'

export const isReviewId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
export const isReviewRating = (value: unknown): value is ReviewRating =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5
export const isUnicodeText = (value: unknown): value is string =>
  typeof value === 'string' && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value)

// Python str.strip includes U+001C..U+001F and excludes the BOM, unlike JS trim.
function isEdgeWhitespace(code: number) {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    (code >= 0x2000 && code <= 0x200a) ||
    [0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000].includes(code)
  )
}

export function normalizeReviewText(value: string): string | null {
  const normalized = value.replace(/\r\n?/g, '\n')
  let start = 0
  let end = normalized.length
  while (start < end && isEdgeWhitespace(normalized.charCodeAt(start))) start += 1
  while (end > start && isEdgeWhitespace(normalized.charCodeAt(end - 1))) end -= 1
  return normalized.slice(start, end) || null
}

export function invalidReviewInput(): never {
  throw new ApiError('VALIDATION_ERROR', 'Проверьте оценку, текст и версию отзыва.', 422)
}

export function requireReviewId(value: unknown): number {
  if (!isReviewId(value)) return invalidReviewInput()
  return value
}

export function reviewPagination({ page = 1, pageSize = 10 }: ReviewPagination = {}) {
  if (!isReviewId(page) || !isReviewId(pageSize) || pageSize > 100) return invalidReviewInput()
  return { page, pageSize }
}

export function reviewCreateBody(input: ReviewCreateInput): ReviewCreateInput {
  if (!isReviewRating(input.rating)) return invalidReviewInput()
  if (input.comment === undefined) return { rating: input.rating }
  if (input.comment === null) return { rating: input.rating, comment: null }
  if (!isUnicodeText(input.comment)) return invalidReviewInput()
  const comment = normalizeReviewText(input.comment)
  if (comment !== null && [...comment].length > 2000) return invalidReviewInput()
  return { rating: input.rating, comment }
}

export function reviewHideReason(value: unknown): string {
  if (!isUnicodeText(value)) return invalidReviewInput()
  const reason = normalizeReviewText(value)
  if (reason === null || [...reason].length < 3 || [...reason].length > 500)
    return invalidReviewInput()
  return reason
}
