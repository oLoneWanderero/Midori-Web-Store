import type { ProductRating } from './rating'
import './product-rating.css'

const averageFormat = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const countFormat = new Intl.NumberFormat('ru-RU')
const countPlural = new Intl.PluralRules('ru-RU')

function ratingCountText(count: number): string {
  const plural = countPlural.select(count)
  const word = plural === 'one' ? 'оценка' : plural === 'few' ? 'оценки' : 'оценок'
  return `${countFormat.format(count)} ${word}`
}

export function ProductRatingSummary({ rating, id }: { rating: ProductRating; id?: string }) {
  if (rating.rating_average === null)
    return (
      <span className="product-rating product-rating--empty" id={id}>
        Нет оценок
      </span>
    )

  const average = averageFormat.format(rating.rating_average)
  const count = ratingCountText(rating.rating_count)
  const description = `Средняя оценка ${average} из 5. ${count}.`
  return (
    <>
      <span className="product-rating" role="img" aria-label={description}>
        <span className="product-rating__score" aria-hidden="true">
          <span className="product-rating__star">★</span>
          <span>{average} / 5</span>
        </span>
        <span className="product-rating__count" aria-hidden="true">
          {count}
        </span>
      </span>
      {id && (
        <span id={id} hidden>
          {description}
        </span>
      )}
    </>
  )
}
