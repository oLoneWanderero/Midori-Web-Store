import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  accountOrderQuery,
  accountOrderQueryKey,
  accountOrdersQueryKey,
  canCancelAccountOrder,
  cancelAccountOrder,
} from '../../entities/order/account'
import type { AccountOrder } from '../../entities/order/account'
import { clearAuthenticatedSession } from '../auth/session-cache'
import { Button, Dialog } from '../../shared/ui'
import { cancellationErrorMessage, cancellationIssue } from './cancellation'

export function OrderCancellation({ order }: { order: AccountOrder }) {
  const [open, setOpen] = useState(false)
  const [dialogError, setDialogError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [refreshing, setRefreshing] = useState(false)
  const keepOrderRef = useRef<HTMLButtonElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const orderId = String(order.id)
  const mutation = useMutation({ mutationFn: () => cancelAccountOrder(orderId), retry: false })
  const canCancel = canCancelAccountOrder(order)

  const changeOpen = (next: boolean) => {
    if (mutation.isPending || refreshing) return
    setOpen(next)
    if (!next) {
      setDialogError(undefined)
      mutation.reset()
    }
  }

  const refreshOrder = async () => {
    setRefreshing(true)
    try {
      await queryClient.fetchQuery({ ...accountOrderQuery(orderId), staleTime: 0 })
    } catch (error) {
      if (cancellationIssue(error) === 'session-expired') {
        clearAuthenticatedSession(queryClient)
        navigate('/login', {
          replace: true,
          state: { returnTo: `/profile/orders/${orderId}`, reason: 'expired' },
        })
      }
    } finally {
      setRefreshing(false)
    }
  }

  const confirmCancellation = async () => {
    setDialogError(undefined)
    setNotice(undefined)
    mutation.reset()
    try {
      const updated = await mutation.mutateAsync()
      queryClient.setQueryData(accountOrderQueryKey(orderId), updated)
      await queryClient.invalidateQueries({ queryKey: accountOrdersQueryKey, refetchType: 'none' })
      setOpen(false)
      setNotice('Заказ отменён. Резерв товаров снят.')
    } catch (error) {
      const issue = cancellationIssue(error)
      if (issue === 'session-expired') {
        setOpen(false)
        clearAuthenticatedSession(queryClient)
        navigate('/login', {
          replace: true,
          state: { returnTo: `/profile/orders/${orderId}`, reason: 'expired' },
        })
        return
      }
      if (issue === 'conflict' || issue === 'not-found') {
        setOpen(false)
        setNotice(
          issue === 'conflict'
            ? 'Состояние заказа изменилось. Показаны актуальные данные.'
            : undefined,
        )
        await refreshOrder()
        return
      }
      setDialogError(cancellationErrorMessage(error))
    }
  }

  return (
    <div className="profile-order-cancel">
      {notice && (
        <p className="profile-order-cancel__notice" role="status">
          {notice}
        </p>
      )}
      {canCancel && (
        <Button
          variant="secondary"
          className="profile-order-cancel__trigger"
          disabled={refreshing}
          onClick={() => {
            setNotice(undefined)
            setOpen(true)
          }}
        >
          Отменить заказ
        </Button>
      )}
      <Dialog
        open={open && canCancel}
        onOpenChange={changeOpen}
        initialFocusRef={keepOrderRef}
        title={`Отменить заказ №${order.id}?`}
        description="После отмены резерв товаров будет снят. Восстановить заказ не получится."
      >
        {dialogError && (
          <p className="profile-order-cancel__error" role="alert">
            {dialogError}
          </p>
        )}
        <div className="profile-order-cancel__dialog-actions">
          <Button
            ref={keepOrderRef}
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => changeOpen(false)}
          >
            Оставить заказ
          </Button>
          <Button
            className="profile-order-cancel__confirm"
            loading={mutation.isPending}
            onClick={() => {
              void confirmCancellation()
            }}
          >
            Подтвердить отмену
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
