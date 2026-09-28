import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { canRunStaffOrderCommand, runStaffOrderCommand, staffOrderQueryKey, staffOrdersQueryKey } from '../../entities/order/staff'
import type { StaffOrder, StaffOrderCommand } from '../../entities/order/staff'
import { ApiError } from '../../shared/api'
import { Button, Dialog } from '../../shared/ui'
import { clearAuthenticatedSession } from '../auth/session-cache'

type ConfirmedCommand = Extract<StaffOrderCommand, 'complete' | 'cancel'>

const successMessage: Record<StaffOrderCommand, string> = {
  'start-assembling': 'Сборка заказа начата.',
  'mark-ready': 'Заказ отмечен готовым к получению. Срок резерва обновлён.',
  complete: 'Выдача подтверждена. Заказ завершён.',
  cancel: 'Заказ отменён. Резерв товаров снят.',
}

function actionErrorMessage(command: StaffOrderCommand, error: unknown) {
  if (error instanceof ApiError && error.status === 409) return 'Состояние заказа изменилось. Обновите страницу и проверьте доступные действия.'
  if (error instanceof ApiError && error.status === 404) return 'Заказ больше недоступен.'
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR') return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  return command === 'cancel' ? 'Не удалось отменить заказ. Попробуйте ещё раз.' : 'Не удалось изменить состояние заказа. Попробуйте ещё раз.'
}

export function StaffOrderActions({ order }: { order: StaffOrder }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const sectionRef = useRef<HTMLElement>(null)
  const safeDialogActionRef = useRef<HTMLButtonElement>(null)
  const [confirmation, setConfirmation] = useState<ConfirmedCommand | null>(null)
  const [notice, setNotice] = useState<string>()
  const [error, setError] = useState<string>()
  const mutation = useMutation({ mutationFn: (command: StaffOrderCommand) => runStaffOrderCommand(String(order.id), command), retry: false })
  const pending = mutation.isPending
  const pendingCommand = mutation.variables
  const canStart = canRunStaffOrderCommand(order.status, 'start-assembling')
  const canMarkReady = canRunStaffOrderCommand(order.status, 'mark-ready')
  const canComplete = canRunStaffOrderCommand(order.status, 'complete')
  const canCancel = canRunStaffOrderCommand(order.status, 'cancel')

  const execute = async (command: StaffOrderCommand) => {
    setError(undefined)
    setNotice(undefined)
    mutation.reset()
    try {
      const updated = await mutation.mutateAsync(command)
      queryClient.setQueryData(staffOrderQueryKey(String(order.id)), updated)
      await queryClient.invalidateQueries({ queryKey: staffOrdersQueryKey, refetchType: 'none' })
      setConfirmation(null)
      setNotice(successMessage[command])
    } catch (caught) {
      if (caught instanceof ApiError && (caught.status === 401 || caught.code === 'SESSION_EXPIRED' || caught.code === 'AUTH_SESSION_EXPIRED')) {
        setConfirmation(null)
        clearAuthenticatedSession(queryClient)
        navigate('/login', { replace: true, state: { returnTo: `/staff/orders/${order.id}`, reason: 'expired' } })
        return
      }
      setError(actionErrorMessage(command, caught))
    }
  }

  const changeConfirmation = (open: boolean) => {
    if (pending) return
    if (!open) {
      setConfirmation(null)
      setError(undefined)
      mutation.reset()
    }
  }

  const openConfirmation = (command: ConfirmedCommand) => {
    setNotice(undefined)
    setError(undefined)
    mutation.reset()
    setConfirmation(command)
  }

  const completeDialog = confirmation === 'complete'
  return <section ref={sectionRef} tabIndex={-1} className="staff-order-card staff-order-actions" aria-labelledby="staff-order-actions-title">
    <h2 id="staff-order-actions-title">Действия с заказом</h2>
    {notice && <p className="staff-order-actions__notice" role="status">{notice}</p>}
    {error && confirmation === null && <p className="staff-order-actions__error" role="alert">{error}</p>}
    {(canStart || canMarkReady || canComplete || canCancel) ? <div className="staff-order-actions__buttons">
      {canStart && <Button loading={pending && pendingCommand === 'start-assembling'} disabled={pending} onClick={() => { void execute('start-assembling') }}>Начать сборку</Button>}
      {canMarkReady && <Button loading={pending && pendingCommand === 'mark-ready'} disabled={pending} onClick={() => { void execute('mark-ready') }}>Отметить готовым</Button>}
      {canComplete && <Button disabled={pending} onClick={() => openConfirmation('complete')}>Подтвердить выдачу</Button>}
      {canCancel && <Button variant="secondary" className="staff-order-actions__cancel" disabled={pending} onClick={() => openConfirmation('cancel')}>Отменить заказ</Button>}
    </div> : <p className="staff-order-actions__empty">Для текущего статуса действий нет.</p>}

    <Dialog open={confirmation !== null && (confirmation === 'complete' ? canComplete : canCancel)} onOpenChange={changeConfirmation}
      fallbackFocusRef={sectionRef} initialFocusRef={safeDialogActionRef}
      title={completeDialog ? `Выдать заказ №${order.id}?` : `Отменить заказ №${order.id}?`}
      description={completeDialog
        ? 'Подтвердите, что покупатель получил и оплатил заказ в магазине. После выдачи изменить заказ нельзя.'
        : 'Резерв товаров будет снят. Восстановить заказ после отмены нельзя.'}>
      {error && <p className="staff-order-actions__error" role="alert">{error}</p>}
      <div className="staff-order-actions__dialog-buttons">
        <Button ref={safeDialogActionRef} variant="secondary" disabled={pending} onClick={() => changeConfirmation(false)}>{completeDialog ? 'Вернуться к заказу' : 'Не отменять'}</Button>
        <Button className={completeDialog ? '' : 'staff-order-actions__danger'} loading={pending} onClick={() => { if (confirmation) void execute(confirmation) }}>
          {completeDialog ? 'Подтвердить выдачу' : 'Подтвердить отмену'}
        </Button>
      </div>
    </Dialog>
  </section>
}
