import type { PublicReview } from './model'
import { useId } from 'react'
import './review-card.css'

const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

export function ReviewCard({ review }: { review: PublicReview }) {
  const authorId = useId()
  return (
    <article className="review-card" aria-labelledby={authorId}>
      <div className="review-card__header">
        <h3 id={authorId}>{review.author_name}</h3>
        <time dateTime={review.created_at}>{dateFormat.format(new Date(review.created_at))}</time>
      </div>
      <div className="review-card__rating" role="img" aria-label={`Оценка: ${review.rating} из 5`}>
        <span className="review-card__stars" aria-hidden="true">
          {'★'.repeat(review.rating)}
          <span>{'☆'.repeat(5 - review.rating)}</span>
        </span>
        <span aria-hidden="true">{review.rating} из 5</span>
      </div>
      {review.comment !== null && <p className="review-card__comment">{review.comment}</p>}
    </article>
  )
}
