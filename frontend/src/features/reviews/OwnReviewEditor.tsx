import type { OwnReview, ReviewActor } from '../../entities/review/model'
import { ReviewCommandFeedback } from './ReviewCommandFeedback'
import { ReviewForm } from './ReviewForm'
import { useReviewCommand } from './useReviewCommand'
import { useReviewUnavailable } from './availability'

export function OwnReviewEditor({
  productId,
  actor,
  authorName,
  initialReview,
  onComplete,
  onCancel,
  canWrite,
}: {
  productId: number
  actor: ReviewActor
  authorName: string
  initialReview: OwnReview | null
  onComplete: (message: string) => void
  onCancel: () => void
  canWrite: boolean
}) {
  const productUnavailable = useReviewUnavailable()
  const command = useReviewCommand({
    productId,
    actor,
    initialReview,
    onComplete,
    canWrite,
    canCreate: !productUnavailable,
  })
  const saving = command.snapshot !== null
  const creationUnavailable = !saving && productUnavailable
  return (
    <>
      {command.snapshot?.is_hidden && (
        <div className="own-review__hidden">
          <h4>Отзыв скрыт</h4>
          <p className="review-form__text">{command.snapshot.hidden_reason}</p>
          <p>
            Изменение оценки или текста не отменяет скрытие. Восстановить отзыв может администратор.
          </p>
        </div>
      )}
      <ReviewForm
        authorName={authorName}
        {...(initialReview ? { initialValues: initialReview } : {})}
        title={saving ? 'Редактирование отзыва' : 'Ваш отзыв'}
        onSave={command.save}
        saveLabel={
          saving
            ? command.checked
              ? 'Сохранить мою редакцию'
              : 'Сохранить изменения'
            : command.checked
              ? 'Опубликовать новый отзыв'
              : 'Опубликовать отзыв'
        }
        saveDisabled={command.needsCheck || command.unavailable || !canWrite || creationUnavailable}
        busy={command.busy}
        serverErrors={command.fieldErrors}
        onCancel={onCancel}
      >
        {creationUnavailable && (
          <p role="status">
            Товар недоступен. Новый отзыв можно оставить после восстановления товара; введённый
            текст остаётся в форме.
          </p>
        )}
        <ReviewCommandFeedback command={command} />
      </ReviewForm>
    </>
  )
}
