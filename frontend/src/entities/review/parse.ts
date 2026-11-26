import { ApiError } from '../../shared/api/errors'
import type { AdminReview, OwnReview, PublicReview, ReviewPage } from './model'
import { isReviewId, isReviewRating, isUnicodeText } from './validation'

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, min: number, max: number): value is string =>
  isUnicodeText(value) && [...value].length >= min && [...value].length <= max
function timestamp(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    value.startsWith('0000') ||
    !Number.isFinite(Date.parse(value))
  )
    return false
  const day = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value.slice(0, 10)
}

export function invalidReviewResponse(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные отзывов.')
}

export function parsePublicReview(value: unknown): PublicReview {
  if (
    !record(value) ||
    !isReviewId(value.id) ||
    !isReviewRating(value.rating) ||
    !(value.comment === null || text(value.comment, 1, 2000)) ||
    !text(value.author_name, 2, 100) ||
    !timestamp(value.created_at) ||
    !timestamp(value.updated_at)
  )
    return invalidReviewResponse()
  return {
    id: value.id,
    rating: value.rating,
    comment: value.comment,
    author_name: value.author_name,
    created_at: value.created_at,
    updated_at: value.updated_at,
  }
}

export function parseOwnReview(value: unknown): OwnReview {
  const review = parsePublicReview(value)
  if (
    !record(value) ||
    !isReviewId(value.product_id) ||
    !isReviewId(value.version) ||
    typeof value.is_hidden !== 'boolean' ||
    !(value.hidden_reason === null || text(value.hidden_reason, 3, 500)) ||
    value.is_hidden !== (value.hidden_reason !== null)
  )
    return invalidReviewResponse()
  return {
    ...review,
    product_id: value.product_id,
    version: value.version,
    is_hidden: value.is_hidden,
    hidden_reason: value.hidden_reason,
  }
}

export function parseOwnReviewEnvelope(value: unknown): OwnReview | null {
  if (!record(value)) return invalidReviewResponse()
  return value.review === null ? null : parseOwnReview(value.review)
}

export function parseAdminReview(value: unknown): AdminReview {
  const review = parseOwnReview(value)
  if (
    !record(value) ||
    !isReviewId(value.author_id) ||
    !text(value.product_name, 1, 200) ||
    typeof value.product_slug !== 'string' ||
    value.product_slug.length > 200 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.product_slug) ||
    !(value.hidden_at === null || timestamp(value.hidden_at)) ||
    !(value.hidden_by === null || isReviewId(value.hidden_by)) ||
    (review.is_hidden
      ? value.hidden_at === null || value.hidden_by === null
      : value.hidden_at !== null || value.hidden_by !== null)
  )
    return invalidReviewResponse()
  return {
    ...review,
    author_id: value.author_id,
    product_name: value.product_name,
    product_slug: value.product_slug,
    hidden_at: value.hidden_at,
    hidden_by: value.hidden_by,
  }
}

export function parseReviewPage<T extends PublicReview>(
  value: unknown,
  parseItem: (item: unknown) => T,
  page: number,
  pageSize: number,
): ReviewPage<T> {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    typeof value.total !== 'number' ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0 ||
    value.page !== page ||
    value.page_size !== pageSize ||
    value.items.length !== Math.min(pageSize, Math.max(0, value.total - (page - 1) * pageSize))
  )
    return invalidReviewResponse()
  const items = value.items.map(parseItem)
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalidReviewResponse()
  return { items, total: value.total, page, page_size: pageSize }
}
