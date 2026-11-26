import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { reviewApi } from '../../entities/review/api'
import type { OwnReview, ReviewActor, ReviewCreateInput } from '../../entities/review/model'
import {
  invalidateReviewQueries,
  invalidatePublicReviewQueries,
  reviewQueries,
} from '../../entities/review/queries'
import { ApiError } from '../../shared/api/errors'
import { isCurrentReviewActor, requireReviewActor, synchronizeReviewSession } from './session'
import { getSessionScope, isCurrentSessionScope } from '../../shared/api/session-scope'
import { hasUnknownReviewResult, reviewFieldErrors } from './write-errors'
import type { ReviewFieldErrors } from './write-errors'

type Intent =
  | { kind: 'create'; input: ReviewCreateInput }
  | { kind: 'update'; input: ReviewCreateInput; review: OwnReview }
  | { kind: 'delete'; review: OwnReview }

function reachedGoal(intent: Intent, current: OwnReview | null) {
  if (intent.kind === 'delete') return current?.id !== intent.review.id
  return (
    current !== null &&
    (intent.kind === 'create' || current.id === intent.review.id) &&
    current.rating === intent.input.rating &&
    current.comment === (intent.input.comment ?? null)
  )
}

export function useReviewCommand({
  productId,
  actor,
  initialReview,
  onComplete,
  canWrite = true,
  canCreate = true,
}: {
  productId: number
  actor: ReviewActor
  initialReview: OwnReview | null
  onComplete: (message: string) => void
  canWrite?: boolean
  canCreate?: boolean
}) {
  const client = useQueryClient()
  const [scope] = useState(() => getSessionScope(client))
  const [snapshot, setSnapshot] = useState(initialReview)
  const [message, setMessage] = useState('')
  const [needsCheck, setNeedsCheck] = useState(false)
  const [checked, setChecked] = useState(false)
  const [checking, setChecking] = useState(false)
  const [working, setWorking] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<ReviewFieldErrors>({})
  const running = useRef(false)
  const dispatched = useRef(false)
  const lastIntent = useRef<Intent | null>(null)
  const ownKey = reviewQueries.own(productId, actor).queryKey
  const mutation = useMutation({
    mutationKey: [...ownKey, 'command'],
    retry: false,
    mutationFn: async (intent: Intent) => {
      dispatched.current = false
      await requireReviewActor(client, actor, scope)
      dispatched.current = true
      if (intent.kind === 'create') return reviewApi.createReview(productId, intent.input)
      if (intent.kind === 'update')
        return reviewApi.updateReview(intent.review.id, {
          ...intent.input,
          version: intent.review.version,
        })
      await reviewApi.deleteReview(intent.review.id, intent.review.version)
      return null
    },
  })

  async function complete(current: OwnReview | null, notice: string) {
    if (!isCurrentReviewActor(client, actor, scope)) {
      await invalidatePublicReviewQueries(client, productId)
      return
    }
    await client.cancelQueries({ queryKey: ownKey, exact: true })
    if (!isCurrentReviewActor(client, actor, scope)) {
      await invalidatePublicReviewQueries(client, productId)
      return
    }
    client.setQueryData(ownKey, current)
    await invalidateReviewQueries(client)
    if (isCurrentReviewActor(client, actor, scope)) onComplete(notice)
  }

  async function perform(intent: Intent) {
    if (
      running.current ||
      needsCheck ||
      unavailable ||
      !canWrite ||
      (intent.kind === 'create' && !canCreate)
    )
      return
    running.current = true
    setWorking(true)
    lastIntent.current = intent
    setMessage('')
    setFieldErrors({})
    try {
      const current = await mutation.mutateAsync(intent)
      await complete(current, intent.kind === 'delete' ? 'Отзыв удалён.' : 'Отзыв сохранён.')
    } catch (error) {
      if (!isCurrentSessionScope(client, scope)) {
        if (dispatched.current) await invalidatePublicReviewQueries(client, productId)
        return
      }
      if (dispatched.current && hasUnknownReviewResult(error)) {
        setNeedsCheck(true)
        setMessage(
          'Не удалось подтвердить результат. Проверьте состояние отзыва перед повторной отправкой.',
        )
        await invalidatePublicReviewQueries(client, productId)
      } else if (
        error instanceof ApiError &&
        (error.code === 'REVIEW_VERSION_CONFLICT' ||
          error.code === 'REVIEW_ALREADY_EXISTS' ||
          error.status === 404)
      ) {
        setNeedsCheck(true)
        setMessage(
          'Состояние отзыва изменилось. Загрузите актуальные данные перед новым подтверждением.',
        )
        await invalidatePublicReviewQueries(client, productId)
      } else if (error instanceof ApiError && error.status === 422) {
        setFieldErrors(reviewFieldErrors(error.details))
        setMessage(
          intent.kind === 'delete'
            ? 'Не удалось удалить отзыв. Попробуйте позже.'
            : 'Не удалось сохранить отзыв. Проверьте поля формы; введённый текст остался в форме.',
        )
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
      running.current = false
      setWorking(false)
    }
  }

  async function check() {
    if (running.current || !lastIntent.current) return
    running.current = true
    setChecking(true)
    try {
      await requireReviewActor(client, actor, scope)
      const current = await reviewApi.getOwnReview(productId)
      if (!isCurrentReviewActor(client, actor, scope)) return
      const intent = lastIntent.current
      if (reachedGoal(intent, current)) {
        await complete(
          current,
          intent.kind === 'delete'
            ? current
              ? 'Прежний отзыв удалён. Новый отзыв сохранён без изменений.'
              : 'Отзыва больше нет.'
            : 'Отзыв уже сохранён на сервере.',
        )
        return
      }
      await client.cancelQueries({ queryKey: ownKey, exact: true })
      if (!isCurrentReviewActor(client, actor, scope)) return
      client.setQueryData(ownKey, current)
      setSnapshot(current)
      setUnavailable(false)
      setChecked(true)
      setNeedsCheck(false)
      setMessage(
        intent.kind === 'delete'
          ? 'Отзыв изменился. Проверьте показанную версию и подтвердите удаление заново.'
          : current
            ? 'Ниже показан актуальный отзыв. Проверьте его перед подтверждением; ваш текст сохранён.'
            : 'Отзыва больше нет. Ваш текст сохранён: при отправке будет опубликован новый отзыв.',
      )
      await invalidateReviewQueries(client)
    } catch (error) {
      if (!isCurrentSessionScope(client, scope)) return
      if (error instanceof ApiError && error.status === 404) {
        setUnavailable(true)
        if (error.code === 'PRODUCT_NOT_FOUND')
          await invalidatePublicReviewQueries(client, productId)
        setMessage('Товар недоступен, проверить отзыв не удалось. Введённый текст сохранён.')
      } else {
        setMessage(
          'Не удалось проверить состояние отзыва. Повторите проверку; запись не отправлена повторно.',
        )
        if (error instanceof ApiError && (error.status === 401 || error.status === 403))
          await synchronizeReviewSession(client, error, scope)
      }
    } finally {
      running.current = false
      setChecking(false)
    }
  }

  return {
    snapshot,
    message,
    needsCheck,
    checked,
    unavailable,
    fieldErrors,
    busy: mutation.isPending || checking || working,
    save: (input: ReviewCreateInput) =>
      perform(snapshot ? { kind: 'update', review: snapshot, input } : { kind: 'create', input }),
    remove: () => (snapshot ? perform({ kind: 'delete', review: snapshot }) : Promise.resolve()),
    check,
  }
}
