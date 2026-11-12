import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { reviewApi } from '../../entities/review/api'
import type { OwnReview, ReviewActor, ReviewCreateInput } from '../../entities/review/model'
import { invalidateReviewQueries, reviewQueries } from '../../entities/review/queries'
import { currentUserQueryKey } from '../../entities/user/model'
import { ApiError } from '../../shared/api/errors'
import { isCurrentReviewActor, requireReviewActor } from './session'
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
}: {
  productId: number
  actor: ReviewActor
  initialReview: OwnReview | null
  onComplete: (message: string) => void
}) {
  const client = useQueryClient()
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
    retry: false,
    mutationFn: async (intent: Intent) => {
      dispatched.current = false
      await requireReviewActor(client, actor)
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
    if (!isCurrentReviewActor(client, actor)) return
    await client.cancelQueries({ queryKey: ownKey, exact: true })
    if (!isCurrentReviewActor(client, actor)) return
    client.setQueryData(ownKey, current)
    await invalidateReviewQueries(client)
    if (isCurrentReviewActor(client, actor)) onComplete(notice)
  }

  async function perform(intent: Intent) {
    if (running.current || needsCheck || unavailable) return
    running.current = true
    setWorking(true)
    lastIntent.current = intent
    setMessage('')
    setFieldErrors({})
    try {
      const current = await mutation.mutateAsync(intent)
      await complete(current, intent.kind === 'delete' ? 'Отзыв удалён.' : 'Отзыв сохранён.')
    } catch (error) {
      if (dispatched.current && hasUnknownReviewResult(error)) {
        setNeedsCheck(true)
        setMessage(
          'Не удалось подтвердить результат. Проверьте состояние отзыва перед повторной отправкой.',
        )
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
          await client.invalidateQueries({ queryKey: currentUserQueryKey, exact: true })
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
      await requireReviewActor(client, actor)
      const current = await reviewApi.getOwnReview(productId)
      if (!isCurrentReviewActor(client, actor)) return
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
      if (!isCurrentReviewActor(client, actor)) return
      client.setQueryData(ownKey, current)
      setSnapshot(current)
      setChecked(true)
      setNeedsCheck(false)
      setMessage(
        intent.kind === 'delete'
          ? 'Отзыв изменился. Проверьте показанную версию и подтвердите удаление заново.'
          : current
            ? 'Ниже показан актуальный отзыв. Проверьте его перед подтверждением; ваш текст сохранён.'
            : 'Отзыва больше нет. Ваш текст сохранён: при отправке будет опубликован новый отзыв.',
      )
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setUnavailable(true)
        setMessage('Товар недоступен, проверить отзыв не удалось. Введённый текст сохранён.')
      } else {
        setMessage(
          'Не удалось проверить состояние отзыва. Повторите проверку; запись не отправлена повторно.',
        )
        if (error instanceof ApiError && (error.status === 401 || error.status === 403))
          await client.invalidateQueries({ queryKey: currentUserQueryKey, exact: true })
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
