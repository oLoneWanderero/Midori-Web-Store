import { ApiError } from '../../shared/api/errors'

export type ProductRating = {
  rating_average: number | null
  rating_count: number
}

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать рейтинг товара.')
}

export function parseProductRating(value: Record<string, unknown>): ProductRating {
  const { rating_average: average, rating_count: count } = value
  if (
    !Object.hasOwn(value, 'rating_average') ||
    !Object.hasOwn(value, 'rating_count') ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0
  )
    return invalid()

  if (average === null) {
    if (count !== 0) return invalid()
    return { rating_average: null, rating_count: count }
  }
  if (
    count === 0 ||
    typeof average !== 'number' ||
    !Number.isFinite(average) ||
    average < 1 ||
    average > 5 ||
    Math.round(average * 10) / 10 !== average
  )
    return invalid()

  return { rating_average: average, rating_count: count }
}
