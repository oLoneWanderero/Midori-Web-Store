import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { productReviewsKey, reviewQueries } from '../../entities/review/queries'
import type { OwnReview } from '../../entities/review/model'
import type { CurrentUser } from '../../entities/user/model'
import { ReviewCard } from '../../entities/review/ReviewCard'
import { ApiError } from '../../shared/api/errors'
import { Button, ErrorState, LoadingState } from '../../shared/ui'
import { OwnReviewEditor } from './OwnReviewEditor'
import { ReviewDeleteDialog } from './ReviewDeleteDialog'
import { useSessionScope } from '../auth/useSessionScope'
import { isReviewSessionFailure, synchronizeReviewSession } from './session'
import { ReviewSessionMessage } from './ReviewSessionMessage'
import { useReviewUnavailable } from './availability'

export function OwnReviewPanel({ productId, user }: { productId: number; user: CurrentUser }) {
  const own = useQuery({ ...reviewQueries.own(productId, user), refetchOnMount: 'always' })
  const client = useQueryClient()
  const scope = useSessionScope()
  const productUnavailable = useReviewUnavailable()
  const { refetch } = own
  const previousAvailability = useRef(productUnavailable)
  useEffect(() => {
    if (previousAvailability.current !== productUnavailable) void refetch()
    previousAvailability.current = productUnavailable
  }, [productUnavailable, refetch])
  useEffect(() => {
    if (own.isError && isReviewSessionFailure(own.error))
      void synchronizeReviewSession(client, own.error, scope)
  }, [client, own.isError, own.error, scope])
  useEffect(() => {
    if (
      !productUnavailable &&
      own.isError &&
      own.error instanceof ApiError &&
      own.error.code === 'PRODUCT_NOT_FOUND'
    )
      void client.invalidateQueries({ queryKey: productReviewsKey(productId) })
  }, [client, own.isError, own.error, productId, productUnavailable])
  if (own.isError && isReviewSessionFailure(own.error))
    return <ReviewSessionMessage error={own.error} />
  if (own.data === undefined && own.isPending) return <LoadingState label="Загружаем ваш отзыв…" />
  const error = own.isError ? (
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
  ) : null
  return (
    <>
      {error}
      {own.data !== undefined && (
        <OwnReviewWorkspace
          productId={productId}
          user={user}
          review={own.data}
          fetching={own.isFetching}
          canWrite={!(own.isError && own.error instanceof ApiError && own.error.status === 404)}
        />
      )}
    </>
  )
}

function OwnReviewWorkspace({
  productId,
  user,
  review,
  fetching,
  canWrite,
}: {
  productId: number
  user: CurrentUser
  review: OwnReview | null
  fetching: boolean
  canWrite: boolean
}) {
  const [editing, setEditing] = useState<{ review: OwnReview | null } | null>(() =>
    review === null ? { review: null } : null,
  )
  const [deleting, setDeleting] = useState<OwnReview | null>(null)
  const [notice, setNotice] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const previousEdit = useRef(editing)
  useEffect(() => {
    if (previousEdit.current && !editing) editButton.current?.focus()
    else if (!previousEdit.current && editing) title.current?.focus()
    previousEdit.current = editing
  }, [editing])
  useEffect(() => {
    if (notice) title.current?.focus()
  }, [notice])

  function complete(message: string) {
    setNotice(message)
    setEditing(null)
    setDeleting(null)
  }

  if (editing)
    return (
      <section
        className="own-review"
        aria-label={editing.review ? 'Ваш сохранённый отзыв' : 'Форма отзыва'}
      >
        <h3 ref={title} tabIndex={-1} className="visually-hidden">
          Управление отзывом
        </h3>
        {editing.review && review && editing.review.version !== review.version && (
          <p role="alert">Отзыв изменился. При сохранении его версия будет проверена.</p>
        )}
        <OwnReviewEditor
          productId={productId}
          actor={user}
          authorName={user.name}
          initialReview={editing.review}
          onComplete={complete}
          onCancel={() => setEditing(null)}
          canWrite={canWrite}
        />
      </section>
    )
  return (
    <section className="review-form own-review" aria-label="Ваш сохранённый отзыв">
      <h3 ref={title} tabIndex={-1}>
        Ваш отзыв
      </h3>
      {notice && <p role="status">{notice}</p>}
      {review && <ReviewCard review={review} />}
      {review?.is_hidden && (
        <div className="own-review__hidden">
          <h4>Отзыв скрыт</h4>
          <p className="review-form__text">{review.hidden_reason}</p>
          <p>
            Изменение оценки или текста не отменяет скрытие. Восстановить отзыв может администратор.
          </p>
        </div>
      )}
      <div className="review-form__actions">
        <Button
          ref={editButton}
          variant="secondary"
          onClick={() => {
            setNotice('')
            setEditing({ review })
          }}
          disabled={fetching || deleting !== null || !canWrite}
        >
          {review ? 'Изменить отзыв' : 'Оставить отзыв'}
        </Button>
        {review && (
          <Button
            variant="danger"
            disabled={fetching || deleting !== null || !canWrite}
            onClick={() => setDeleting(review)}
          >
            Удалить отзыв
          </Button>
        )}
      </div>
      {deleting && (
        <ReviewDeleteDialog
          review={deleting}
          actor={user}
          fallbackFocusRef={title}
          onClose={() => setDeleting(null)}
          onComplete={complete}
          canWrite={canWrite}
        />
      )}
    </section>
  )
}
