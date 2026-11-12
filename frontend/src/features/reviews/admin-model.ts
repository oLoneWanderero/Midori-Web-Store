import { z } from 'zod'
import type { AdminReviewFilters } from '../../entities/review/model'
import { isReviewId, isUnicodeText, normalizeReviewText } from '../../entities/review/validation'

function parameter(value: string | null) {
  return value !== null && /^\d+$/.test(value) && isReviewId(Number(value))
    ? Number(value)
    : undefined
}

export function readAdminReviewParams(search: URLSearchParams): AdminReviewFilters {
  const productId =
    search.getAll('product_id').length === 1 ? parameter(search.get('product_id')) : undefined
  const hidden = search.getAll('is_hidden').length === 1 ? search.get('is_hidden') : null
  return {
    page: search.getAll('page').length === 1 ? (parameter(search.get('page')) ?? 1) : 1,
    ...(productId === undefined ? {} : { productId }),
    ...(hidden === 'true' || hidden === 'false' ? { isHidden: hidden === 'true' } : {}),
  }
}

export function writeAdminReviewParams(filters: AdminReviewFilters) {
  const params = new URLSearchParams()
  if (filters.productId !== undefined) params.set('product_id', String(filters.productId))
  if (filters.isHidden !== undefined) params.set('is_hidden', String(filters.isHidden))
  if (filters.page && filters.page > 1) params.set('page', String(filters.page))
  return params
}

export const adminReviewFilterSchema = z.object({
  product: z
    .string()
    .refine(
      (value) => value === '' || parameter(value) !== undefined,
      'Введите положительный целый номер товара.',
    ),
  visibility: z.enum(['all', 'visible', 'hidden']),
})

export const reviewModerationSchema = z.object({
  reason: z.string().superRefine((value, context) => {
    const normalized = normalizeReviewText(value)
    if (!isUnicodeText(value))
      context.addIssue({ code: 'custom', message: 'Причина содержит недопустимый символ.' })
    else if (normalized === null || [...normalized].length < 3 || [...normalized].length > 500)
      context.addIssue({ code: 'custom', message: 'Укажите причину длиной от 3 до 500 символов.' })
  }),
})
