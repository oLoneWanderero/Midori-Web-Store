import { useRef, useState } from 'react'
import type { RefObject } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { reviewApi } from '../../entities/review/api'
import type { AdminReview, ReviewActor } from '../../entities/review/model'
import {
  invalidateReviewQueries,
  privateReviewsKey,
  invalidatePublicReviewQueries,
} from '../../entities/review/queries'
import { reviewHideReason } from '../../entities/review/validation'
import { ReviewCard } from '../../entities/review/ReviewCard'
import { ApiError } from '../../shared/api/errors'
import { Button, Dialog, Textarea } from '../../shared/ui'
import { reviewModerationSchema } from './admin-model'
import { isCurrentReviewActor, requireReviewActor, synchronizeReviewSession } from './session'
import { getSessionScope, isCurrentSessionScope } from '../../shared/api/session-scope'
import { hasUnknownReviewResult } from './write-errors'

export function ReviewModerationDialog({
  review,
  actor,
  onClose,
  fallbackFocusRef,
}: {
  review: AdminReview
  actor: ReviewActor
  onClose: () => void
  fallbackFocusRef?: RefObject<HTMLElement | null>
}) {
  const client = useQueryClient()
  const [scope] = useState(() => getSessionScope(client))
  const [snapshot, setSnapshot] = useState(review)
  const [message, setMessage] = useState('')
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const [checking, setChecking] = useState(false)
  const [working, setWorking] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const submitted = useRef(false)
  const dispatched = useRef(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const action = review.is_hidden ? 'restore' : 'hide'
  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(reviewModerationSchema),
    defaultValues: { reason: '' },
  })
  const mutation = useMutation({
    mutationKey: [...privateReviewsKey, actor.id, actor.role, 'moderate'],
    mutationFn: async (reason: string) => {
      dispatched.current = false
      await requireReviewActor(client, actor, scope)
      dispatched.current = true
      return action === 'hide'
        ? reviewApi.hideReview(snapshot.id, { version: snapshot.version, reason })
        : reviewApi.restoreReview(snapshot.id, { version: snapshot.version })
    },
    retry: false,
  })
  const busy = mutation.isPending || isSubmitting || checking || working

  async function confirm() {
    if (submitted.current || needsRefresh || unavailable) return
    submitted.current = true
    setWorking(true)
    setMessage('')
    try {
      const reason = action === 'hide' ? reviewHideReason(getValues('reason')) : ''
      await mutation.mutateAsync(reason)
      if (!isCurrentReviewActor(client, actor, scope)) {
        await invalidatePublicReviewQueries(client, review.product_id)
        return
      }
      await invalidateReviewQueries(client)
      if (isCurrentReviewActor(client, actor, scope)) onClose()
    } catch (error) {
      if (!isCurrentSessionScope(client, scope)) {
        if (dispatched.current) await invalidatePublicReviewQueries(client, review.product_id)
        return
      }
      if (dispatched.current && hasUnknownReviewResult(error)) {
        setNeedsRefresh(true)
        setMessage(
          'Не удалось подтвердить результат. Проверьте состояние отзыва перед повторным действием.',
        )
        await invalidatePublicReviewQueries(client, review.product_id)
      } else if (error instanceof ApiError && error.code === 'REVIEW_VERSION_CONFLICT') {
        setNeedsRefresh(true)
        setMessage(
          'Отзыв изменился. Загрузите актуальные данные и проверьте их перед подтверждением.',
        )
        await invalidatePublicReviewQueries(client, review.product_id)
      } else if (error instanceof ApiError && error.status === 404) {
        setUnavailable(true)
        setMessage('Отзыв больше недоступен.')
        await invalidateReviewQueries(client)
      } else {
        setMessage(
          error instanceof ApiError && error.code === 'REVIEW_SESSION_CHANGED'
            ? error.message
            : 'Не удалось выполнить действие. Проверьте вход и повторите попытку.',
        )
        if (error instanceof ApiError && (error.status === 401 || error.status === 403))
          await synchronizeReviewSession(client, error, scope)
      }
    } finally {
      submitted.current = false
      setWorking(false)
    }
  }

  async function refresh() {
    if (checking) return
    setChecking(true)
    try {
      await requireReviewActor(client, actor, scope)
      const latest = await reviewApi.getAdminReview(review.id)
      if (!isCurrentReviewActor(client, actor, scope)) return
      setSnapshot(latest)
      await invalidateReviewQueries(client)
      if (!isCurrentReviewActor(client, actor, scope)) return
      const goalReached =
        action === 'restore'
          ? !latest.is_hidden
          : latest.is_hidden && latest.hidden_reason === reviewHideReason(getValues('reason'))
      if (goalReached) {
        onClose()
        return
      }
      setNeedsRefresh(false)
      setMessage('Данные обновлены. Просмотрите отзыв и подтвердите действие заново.')
    } catch (error) {
      if (!isCurrentSessionScope(client, scope)) return
      if (error instanceof ApiError && (error.status === 401 || error.status === 403))
        await synchronizeReviewSession(client, error, scope)
      if (error instanceof ApiError && error.status === 404) {
        setUnavailable(true)
        await invalidateReviewQueries(client)
      }
      setMessage('Не удалось получить актуальный отзыв. Повторите проверку или закройте окно.')
    } finally {
      setChecking(false)
    }
  }

  return (
    <Dialog
      open
      title={action === 'hide' ? 'Скрыть отзыв?' : 'Восстановить отзыв?'}
      initialFocusRef={cancel}
      {...(fallbackFocusRef ? { fallbackFocusRef } : {})}
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <p>{snapshot.product_name}</p>
      <ReviewCard review={snapshot} />
      <p>Состояние модерации: {snapshot.is_hidden ? 'Скрыт' : 'Не скрыт'}.</p>
      {snapshot.is_hidden && <p className="review-form__text">Причина: {snapshot.hidden_reason}</p>}
      <form
        className="review-moderation-form"
        noValidate
        onSubmit={(event) => {
          if (action === 'hide') void handleSubmit(confirm)(event)
          else {
            event.preventDefault()
            void confirm()
          }
        }}
      >
        {action === 'hide' ? (
          <Textarea
            label="Причина скрытия"
            hint="От 3 до 500 символов. Причина будет видна автору."
            rows={4}
            disabled={busy || needsRefresh || unavailable}
            error={errors.reason?.message}
            {...register('reason')}
          />
        ) : (
          <p>Отзыв снова будет доступен посетителям, если товар доступен в каталоге.</p>
        )}
        {message && (
          <p className="management-alert management-alert--error" role="alert">
            {message}
          </p>
        )}
        {needsRefresh && !unavailable && (
          <Button
            variant="secondary"
            onClick={() => {
              void refresh()
            }}
            loading={checking}
            disabled={mutation.isPending}
          >
            Проверить состояние отзыва
          </Button>
        )}
        <div className="management-dialog-actions">
          <Button ref={cancel} variant="secondary" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button
            type="submit"
            loading={mutation.isPending || isSubmitting || working}
            disabled={checking || needsRefresh || unavailable}
          >
            {action === 'hide' ? 'Скрыть' : 'Восстановить'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
