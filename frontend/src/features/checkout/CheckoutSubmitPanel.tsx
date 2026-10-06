import { useEffect, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { cartQuery, cartQueryKey } from '../../entities/cart/model'
import { ApiError } from '../../shared/api'
import { Button } from '../../shared/ui'
import {
  clearOrderAttempt,
  createOrder,
  markOrderAttemptUnknown,
  orderSubmissionIssue,
  saveOrderAttempt,
} from './model'
import type { OrderAttempt, OrderSubmissionIssue } from './model'

function sessionStorageOrUndefined() {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

function safeOrderError(error: unknown) {
  if (error instanceof ApiError && error.code === 'INVALID_RESPONSE')
    return 'Сервер не подтвердил создание заказа. Попробуйте ещё раз.'
  if (
    error instanceof ApiError &&
    (error.code === 'CSRF_INVALID' || error.code === 'CSRF_REQUIRED')
  )
    return 'Защитная сессия устарела. Обновите страницу и проверьте заказ ещё раз.'
  return 'Не удалось оформить заказ. Проверьте данные и попробуйте ещё раз.'
}

const emptyCart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' as const }

export function CheckoutSubmitPanel({
  attempt,
  onAttemptChange,
  onLockedChange,
  onIssue,
}: {
  attempt: OrderAttempt
  onAttemptChange: (attempt: OrderAttempt) => void
  onLockedChange: (locked: boolean) => void
  onIssue: (issue: OrderSubmissionIssue) => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sending = useRef(false)
  const mutation = useMutation({
    mutationFn: () => createOrder(attempt),
    onSuccess: (order) => {
      clearOrderAttempt(sessionStorageOrUndefined())
      queryClient.setQueryData(cartQueryKey, emptyCart)
      void queryClient.fetchQuery({ ...cartQuery, staleTime: 0 }).catch(() => undefined)
      navigate(`/order/${order.public_id}`, { replace: true, state: { confirmedOrder: order } })
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'NETWORK_ERROR') {
        const unknownAttempt = markOrderAttemptUnknown(attempt)
        saveOrderAttempt(sessionStorageOrUndefined(), unknownAttempt)
        onAttemptChange(unknownAttempt)
        return
      }
      const issue = orderSubmissionIssue(error)
      if (!issue) return
      clearOrderAttempt(sessionStorageOrUndefined())
      onIssue(issue)
    },
    onSettled: () => {
      sending.current = false
    },
  })
  const unknown = attempt.status === 'unknown'
  const submit = () => {
    if (sending.current) return
    sending.current = true
    mutation.mutate()
  }

  useEffect(() => {
    onLockedChange(mutation.isPending || unknown)
    return () => onLockedChange(false)
  }, [mutation.isPending, onLockedChange, unknown])

  return (
    <section className="checkout-panel checkout-submit" aria-labelledby="checkout-submit-title">
      <p className="eyebrow">ОФОРМЛЕНИЕ</p>
      <h2 id="checkout-submit-title">Подтверждение заказа</h2>
      {unknown ? (
        <div className="checkout-submit__unknown" role="alert">
          <h3>Результат пока неизвестен</h3>
          <p>
            Ответ сервера не получен. Заказ мог быть создан, поэтому контакты и состав
            зафиксированы. Повторная проверка использует тот же запрос и не создаст второй заказ.
          </p>
        </div>
      ) : (
        <p className="checkout-submit__description">
          После оформления магазин получит предварительный заказ. Оплата производится при получении.
        </p>
      )}
      {mutation.isError && !unknown && (
        <p className="checkout-submit__error" role="alert">
          {safeOrderError(mutation.error)}
        </p>
      )}
      <Button className="checkout-submit__action" loading={mutation.isPending} onClick={submit}>
        {unknown ? 'Проверить результат' : 'Оформить заказ'}
      </Button>
    </section>
  )
}
