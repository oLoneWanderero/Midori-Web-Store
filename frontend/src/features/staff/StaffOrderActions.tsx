import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  canRunStaffOrderCommand,
  runStaffOrderCommand,
  staffOrderCommandResultStatus,
  staffOrderQuery,
  staffOrderQueryKey,
  staffOrdersQueryKey,
} from '../../entities/order/staff'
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
  if (error instanceof ApiError && error.status === 409)
    return 'Состояние заказа изменилось. Обновите страницу и проверьте доступные действия.'
  if (error instanceof ApiError && error.status === 404) return 'Заказ больше недоступен.'
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  return command === 'cancel'
    ? 'Не удалось отменить заказ. Попробуйте ещё раз.'
    : 'Не удалось изменить состояние заказа. Попробуйте ещё раз.'
}

export function StaffOrderActions({ order }: { order: StaffOrder }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const sectionRef = useRef<HTMLElement>(null)
  const safeDialogActionRef = useRef<HTMLButtonElement>(null)
  const requestActiveRef = useRef(false)
  const [confirmation, setConfirmation] = useState<ConfirmedCommand | null>(null)
  const [notice, setNotice] = useState<string>()
  const [error, setError] = useState<string>()
  const [syncing, setSyncing] = useState(false)
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const mutation = useMutation({
    mutationFn: (command: StaffOrderCommand) => runStaffOrderCommand(String(order.id), command),
    retry: false,
  })
  const pending = mutation.isPending
  const busy = pending || syncing
  const pendingCommand = mutation.variables
  const canStart = canRunStaffOrderCommand(
    order.status,
    'start-assembling',
    order.available_actions,
  )
  const canMarkReady = canRunStaffOrderCommand(order.status, 'mark-ready', order.available_actions)
  const canComplete = canRunStaffOrderCommand(order.status, 'complete', order.available_actions)
  const canCancel = canRunStaffOrderCommand(order.status, 'cancel', order.available_actions)

  const sessionExpired = (caught: unknown) =>
    caught instanceof ApiError &&
    (caught.status === 401 ||
      caught.code === 'SESSION_EXPIRED' ||
      caught.code === 'AUTH_SESSION_EXPIRED')

  const endExpiredSession = () => {
    setConfirmation(null)
    clearAuthenticatedSession(queryClient)
    navigate('/login', {
      replace: true,
      state: { returnTo: `/staff/orders/${order.id}`, reason: 'expired' },
    })
  }

  const loadLatestOrder = async () => {
    setSyncing(true)
    try {
      const latest = await queryClient.fetchQuery({
        ...staffOrderQuery(String(order.id)),
        staleTime: 0,
      })
      await queryClient.invalidateQueries({ queryKey: staffOrdersQueryKey, refetchType: 'none' })
      return latest
    } catch (caught) {
      if (sessionExpired(caught)) endExpiredSession()
      return undefined
    } finally {
      setSyncing(false)
    }
  }

  const reconcile = async (command: StaffOrderCommand, reason: 'conflict' | 'unknown') => {
    setConfirmation(null)
    const latest = await loadLatestOrder()
    if (!latest) {
      setNeedsRefresh(true)
      setError('Результат команды не удалось проверить. Обновите данные перед повторным действием.')
      return
    }
    setNeedsRefresh(false)
    setError(undefined)
    if (latest.status === 'EXPIRED') {
      setNotice('Срок резерва истёк. Показаны актуальные данные заказа.')
    } else if (reason === 'unknown' && latest.status === staffOrderCommandResultStatus(command)) {
      setNotice(`${successMessage[command]} Состояние подтверждено после проверки.`)
    } else if (reason === 'unknown') {
      setNotice('Результат команды проверен. Показаны актуальные данные заказа.')
    } else {
      setNotice('Состояние заказа изменилось. Показаны актуальные данные.')
    }
  }

  const execute = async (command: StaffOrderCommand) => {
    if (requestActiveRef.current || needsRefresh) return
    requestActiveRef.current = true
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
      if (sessionExpired(caught)) endExpiredSession()
      else if (caught instanceof ApiError && caught.status === 409)
        await reconcile(command, 'conflict')
      else if (
        caught instanceof ApiError &&
        (caught.code === 'NETWORK_ERROR' || caught.code === 'INVALID_RESPONSE')
      )
        await reconcile(command, 'unknown')
      else setError(actionErrorMessage(command, caught))
    } finally {
      requestActiveRef.current = false
    }
  }

  const refreshBeforeRetry = async () => {
    setError(undefined)
    const latest = await loadLatestOrder()
    if (!latest) {
      setError('Не удалось обновить заказ. Проверьте соединение и попробуйте ещё раз.')
      return
    }
    setNeedsRefresh(false)
    setNotice(
      latest.status === 'EXPIRED'
        ? 'Срок резерва истёк. Показаны актуальные данные заказа.'
        : 'Данные заказа обновлены.',
    )
  }

  const changeConfirmation = (open: boolean) => {
    if (busy) return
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
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="staff-order-card staff-order-actions"
      aria-labelledby="staff-order-actions-title"
    >
      <h2 id="staff-order-actions-title">Действия с заказом</h2>
      {notice && (
        <p className="staff-order-actions__notice" role="status">
          {notice}
        </p>
      )}
      {error && confirmation === null && (
        <p className="staff-order-actions__error" role="alert">
          {error}
        </p>
      )}
      {canStart || canMarkReady || canComplete || canCancel ? (
        <div className="staff-order-actions__buttons">
          {canStart && (
            <Button
              loading={pending && pendingCommand === 'start-assembling'}
              disabled={busy || needsRefresh}
              onClick={() => {
                void execute('start-assembling')
              }}
            >
              Начать сборку
            </Button>
          )}
          {canMarkReady && (
            <Button
              loading={pending && pendingCommand === 'mark-ready'}
              disabled={busy || needsRefresh}
              onClick={() => {
                void execute('mark-ready')
              }}
            >
              Отметить готовым
            </Button>
          )}
          {canComplete && (
            <Button disabled={busy || needsRefresh} onClick={() => openConfirmation('complete')}>
              Подтвердить выдачу
            </Button>
          )}
          {canCancel && (
            <Button
              variant="secondary"
              className="staff-order-actions__cancel"
              disabled={busy || needsRefresh}
              onClick={() => openConfirmation('cancel')}
            >
              Отменить заказ
            </Button>
          )}
        </div>
      ) : (
        <p className="staff-order-actions__empty">Для текущего статуса действий нет.</p>
      )}
      {needsRefresh && (
        <Button
          variant="secondary"
          className="staff-order-actions__refresh"
          loading={syncing}
          onClick={() => {
            void refreshBeforeRetry()
          }}
        >
          Обновить данные
        </Button>
      )}

      <Dialog
        open={confirmation !== null && (confirmation === 'complete' ? canComplete : canCancel)}
        onOpenChange={changeConfirmation}
        fallbackFocusRef={sectionRef}
        initialFocusRef={safeDialogActionRef}
        title={completeDialog ? `Выдать заказ №${order.id}?` : `Отменить заказ №${order.id}?`}
        description={
          completeDialog
            ? 'Подтвердите, что покупатель получил и оплатил заказ в магазине. После выдачи изменить заказ нельзя.'
            : 'Резерв товаров будет снят. Восстановить заказ после отмены нельзя.'
        }
      >
        {error && (
          <p className="staff-order-actions__error" role="alert">
            {error}
          </p>
        )}
        <div className="staff-order-actions__dialog-buttons">
          <Button
            ref={safeDialogActionRef}
            variant="secondary"
            disabled={busy}
            onClick={() => changeConfirmation(false)}
          >
            {completeDialog ? 'Вернуться к заказу' : 'Не отменять'}
          </Button>
          <Button
            className={completeDialog ? '' : 'staff-order-actions__danger'}
            loading={pending}
            onClick={() => {
              if (confirmation) void execute(confirmation)
            }}
          >
            {completeDialog ? 'Подтвердить выдачу' : 'Подтвердить отмену'}
          </Button>
        </div>
      </Dialog>
    </section>
  )
}
