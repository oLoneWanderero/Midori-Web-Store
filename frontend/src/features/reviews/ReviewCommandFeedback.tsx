import { ReviewCard } from '../../entities/review/ReviewCard'
import { Button } from '../../shared/ui'
import type { useReviewCommand } from './useReviewCommand'

export function ReviewCommandFeedback({
  command,
  showReview = true,
}: {
  command: ReturnType<typeof useReviewCommand>
  showReview?: boolean
}) {
  return (
    <>
      {command.message && (
        <p className="review-command-message" role="alert">
          {command.message}
        </p>
      )}
      {command.needsCheck && !command.unavailable && (
        <Button
          variant="secondary"
          loading={command.busy}
          onClick={() => {
            void command.check()
          }}
        >
          Проверить состояние отзыва
        </Button>
      )}
      {showReview && command.checked && command.snapshot && (
        <section className="review-command-current" aria-label="Актуальный отзыв на сервере">
          <h4>Актуальный отзыв на сервере</h4>
          <ReviewCard review={command.snapshot} />
        </section>
      )}
    </>
  )
}
