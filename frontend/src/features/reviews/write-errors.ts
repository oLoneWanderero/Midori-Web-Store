import type { ReviewFormValues } from './form-model'
export { hasUnknownReviewResult } from '../../entities/review/write-result'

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
