import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { reviewQueries } from '../../entities/review/queries'
import type { OwnReview } from '../../entities/review/model'
import type { CurrentUser } from '../../entities/user/model'
import { ReviewCard } from '../../entities/review/ReviewCard'
import { ApiError } from '../../shared/api/errors'
import { Button, ErrorState, LoadingState } from '../../shared/ui'
import { ReviewForm } from './ReviewForm'

export function OwnReviewPanel({ productId, user }: { productId: number; user: CurrentUser }) {
  const own = useQuery({ ...reviewQueries.own(productId, user), refetchOnMount: 'always' })
  const [editing, setEditing] = useState<OwnReview | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const previousEdit = useRef<OwnReview | null>(null)
  useEffect(() => {
    if (previousEdit.current && !editing) editButton.current?.focus()
    previousEdit.current = editing
  }, [editing])
  if (own.isPending) return <LoadingState label="Загружаем ваш отзыв…" />
  if (own.isError)
    return (
      <div className="review-form">
        <ErrorState
          title={
            own.error instanceof ApiError && own.error.status === 404
              ? 'Ваш отзыв недоступен'
              : 'Не удалось загрузить ваш отзыв'
          }
          description="Проверьте актуальное состояние перед подготовкой отзыва."
          onRetry={() => {
            void own.refetch()
          }}
          retrying={own.isFetching}
        />
      </div>
    )
  if (own.data === null) return <ReviewForm key="new" authorName={user.name} />
  const review = own.data
  return (
    <section className="review-form own-review" aria-label="Ваш сохранённый отзыв">
      <h3>Ваш отзыв</h3>
      <ReviewCard review={review} />
      {review.is_hidden && (
        <div className="own-review__hidden">
          <h4>Отзыв скрыт</h4>
          <p className="review-form__text">{review.hidden_reason}</p>
          <p>
            Изменение оценки или текста не отменяет скрытие. Восстановить отзыв может администратор.
          </p>
        </div>
      )}
      {editing ? (
        <>
          {editing.version !== review.version && (
            <p role="alert">
              Отзыв изменился. Отмените изменения, чтобы просмотреть актуальные данные.
            </p>
          )}
          <ReviewForm
            key={`${editing.id}:${editing.version}`}
            authorName={review.author_name}
            initialValues={editing}
            title="Редактирование отзыва"
            onCancel={() => setEditing(null)}
          />
        </>
      ) : (
        <Button
          ref={editButton}
          variant="secondary"
          onClick={() => setEditing(review)}
          disabled={own.isFetching}
        >
          Изменить отзыв
        </Button>
      )}
    </section>
  )
}
