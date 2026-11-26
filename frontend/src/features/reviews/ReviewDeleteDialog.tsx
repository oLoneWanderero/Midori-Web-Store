import { useRef } from 'react'
import type { RefObject } from 'react'
import type { OwnReview, ReviewActor } from '../../entities/review/model'
import { ReviewCard } from '../../entities/review/ReviewCard'
import { Button, Dialog } from '../../shared/ui'
import { ReviewCommandFeedback } from './ReviewCommandFeedback'
import { useReviewCommand } from './useReviewCommand'

export function ReviewDeleteDialog({
  review,
  actor,
  onClose,
  onComplete,
  fallbackFocusRef,
  canWrite = true,
}: {
  review: OwnReview
  actor: ReviewActor
  onClose: () => void
  onComplete: (message: string) => void
  fallbackFocusRef: RefObject<HTMLElement | null>
  canWrite?: boolean
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const command = useReviewCommand({
    productId: review.product_id,
    actor,
    initialReview: review,
    onComplete,
    canWrite,
  })
  return (
    <Dialog
      open
      title="Удалить отзыв?"
      initialFocusRef={cancel}
      fallbackFocusRef={fallbackFocusRef}
      onOpenChange={(open) => {
        if (!open && !command.busy) onClose()
      }}
    >
      <p>
        Оценка и комментарий будут удалены без возможности восстановления. После удаления можно
        оставить новый отзыв.
      </p>
      <ReviewCard review={command.snapshot ?? review} />
      <ReviewCommandFeedback command={command} showReview={false} />
      <div className="review-form__actions review-delete-actions">
        <Button ref={cancel} variant="secondary" disabled={command.busy} onClick={onClose}>
          Отмена
        </Button>
        <Button
          variant="danger"
          loading={command.busy}
          disabled={command.needsCheck || command.unavailable || !canWrite}
          onClick={() => {
            void command.remove()
          }}
        >
          Удалить отзыв
        </Button>
      </div>
    </Dialog>
  )
}
