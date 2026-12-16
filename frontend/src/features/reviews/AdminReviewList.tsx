import { useState } from 'react'
import type { RefObject } from 'react'
import { Link } from 'react-router'
import type { AdminReview, ReviewActor } from '../../entities/review/model'
import { ReviewCard } from '../../entities/review/ReviewCard'
import { Button } from '../../shared/ui'
import { ReviewModerationDialog } from './ReviewModerationDialog'
import './admin-reviews.css'
import './review-form.css'

export function AdminReviewList({
  items,
  actor,
  fallbackFocusRef,
}: {
  items: AdminReview[]
  actor: ReviewActor
  fallbackFocusRef: RefObject<HTMLElement | null>
}) {
  const [selected, setSelected] = useState<AdminReview | null>(null)
  return (
    <>
      <div className="admin-review-list" role="region" aria-label="Отзывы для модерации">
        {items.map((review) => (
          <section
            className="admin-review"
            key={review.id}
            aria-labelledby={`moderation-${review.id}-product`}
          >
            <div className="admin-review__heading">
              <h2 id={`moderation-${review.id}-product`}>
                <Link to={`/staff/products/${review.product_id}`}>{review.product_name}</Link>
              </h2>
              <span
                className={`management-status${review.is_hidden ? '' : ' management-status--active'}`}
              >
                {review.is_hidden ? 'Скрыт' : 'Не скрыт'}
              </span>
            </div>
            <p className="admin-review__product">Товар №{review.product_id}</p>
            <ReviewCard review={review} />
            {review.is_hidden && (
              <div className="own-review__hidden">
                <h3>Причина скрытия</h3>
                <p className="review-form__text">{review.hidden_reason}</p>
              </div>
            )}
            <Button variant="secondary" onClick={() => setSelected(review)}>
              {review.is_hidden ? 'Восстановить отзыв' : 'Скрыть отзыв'}
            </Button>
          </section>
        ))}
      </div>
      {selected && (
        <ReviewModerationDialog
          key={`${selected.id}:${selected.version}`}
          review={selected}
          actor={actor}
          fallbackFocusRef={fallbackFocusRef}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  )
}
