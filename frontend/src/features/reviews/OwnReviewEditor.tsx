import type { OwnReview, ReviewActor } from '../../entities/review/model'
import { ReviewCommandFeedback } from './ReviewCommandFeedback'
import { ReviewForm } from './ReviewForm'
import { useReviewCommand } from './useReviewCommand'

export function OwnReviewEditor({
  productId,
  actor,
  authorName,
  initialReview,
  onComplete,
  onCancel,
}: {
  productId: number
  actor: ReviewActor
  authorName: string
  initialReview: OwnReview | null
  onComplete: (message: string) => void
  onCancel: () => void
}) {
  const command = useReviewCommand({ productId, actor, initialReview, onComplete })
  const saving = command.snapshot !== null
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
        saveDisabled={command.needsCheck || command.unavailable}
        busy={command.busy}
        serverErrors={command.fieldErrors}
        onCancel={onCancel}
      >
        <ReviewCommandFeedback command={command} />
      </ReviewForm>
    </>
  )
}
