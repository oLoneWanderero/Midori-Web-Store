import { ApiError } from '../../shared/api/errors'
import type { ReviewFormValues } from './form-model'

export function hasUnknownReviewResult(error: unknown) {
  return (
    (error instanceof ApiError &&
      (error.code === 'NETWORK_ERROR' ||
        error.code === 'INVALID_RESPONSE' ||
        (error.status !== undefined && error.status >= 500))) ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

export type ReviewFieldErrors = Partial<Record<keyof ReviewFormValues, string>>

export function reviewFieldErrors(details: unknown): ReviewFieldErrors {
  if (!details || typeof details !== 'object' || !('fields' in details)) return {}
  const fields = details.fields
  if (!fields || typeof fields !== 'object') return {}
  return {
    ...('rating' in fields ? { rating: 'Проверьте оценку: выберите значение от 1 до 5.' } : {}),
    ...('comment' in fields
      ? { comment: 'Проверьте текст комментария и ограничение 2000 символов.' }
      : {}),
  }
}
