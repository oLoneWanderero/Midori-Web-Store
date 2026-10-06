import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useParams, useSearchParams } from 'react-router'
import {
  adjustStock,
  receiveStock,
  staffInventoryDetailKey,
  staffInventoryDetailQuery,
  staffInventoryQueryKey,
  staffStockMovementsQuery,
  writeOffStock,
} from '../entities/inventory/staff'
import type { StaffInventoryItem, StockMovementType } from '../entities/inventory/staff'
import { formatOrderDateTime } from '../entities/order/presentation'
import {
  adjustStockSchema,
  inventoryOperationError,
  receiveStockSchema,
  writeOffStockSchema,
} from '../features/staff/inventory-form'
import type {
  AdjustStockValues,
  ReceiveStockValues,
  WriteOffStockValues,
} from '../features/staff/inventory-form'
import { ApiError } from '../shared/api'
import {
  Breadcrumbs,
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Textarea,
} from '../shared/ui'
import './staff-inventory-detail.css'

const movementLabels: Record<StockMovementType, string> = {
  RECEIPT: 'Поступление',
  SALE: 'Продажа',
  WRITE_OFF: 'Списание',
  ADJUSTMENT: 'Корректировка',
}
const historyPageSize = 10
const readPage = (value: string | null) => (value && /^[1-9]\d*$/.test(value) ? Number(value) : 1)

function StockActionForms({
  item,
  onUpdated,
}: {
  item: StaffInventoryItem
  onUpdated: (next: StaffInventoryItem) => void
}) {
  const [receiveMessage, setReceiveMessage] = useState<string>()
  const [writeOffMessage, setWriteOffMessage] = useState<string>()
  const [adjustMessage, setAdjustMessage] = useState<string>()
  const receiveForm = useForm<ReceiveStockValues>({
    resolver: zodResolver(receiveStockSchema),
    defaultValues: { quantity: '', comment: '' },
  })
  const writeOffForm = useForm<WriteOffStockValues>({
    resolver: zodResolver(writeOffStockSchema),
    defaultValues: { quantity: '', reason: '' },
  })
  const adjustForm = useForm<AdjustStockValues>({
    resolver: zodResolver(adjustStockSchema),
    defaultValues: { actual_on_hand: String(item.on_hand), reason: '' },
  })
  const receive = useMutation({
    mutationFn: (values: ReceiveStockValues) =>
      receiveStock(item.sku_id, Number(values.quantity), values.comment.trim()),
    onSuccess: (next) => {
      receiveForm.reset()
      adjustForm.reset({ actual_on_hand: String(next.on_hand), reason: '' })
      setReceiveMessage('Поступление записано.')
      onUpdated(next)
    },
  })
  const writeOff = useMutation({
    mutationFn: (values: WriteOffStockValues) =>
      writeOffStock(item.sku_id, Number(values.quantity), values.reason.trim()),
    onSuccess: (next) => {
      writeOffForm.reset()
      adjustForm.reset({ actual_on_hand: String(next.on_hand), reason: '' })
      setWriteOffMessage('Списание записано.')
      onUpdated(next)
    },
  })
  const adjust = useMutation({
    mutationFn: (values: AdjustStockValues) =>
      adjustStock(item.sku_id, Number(values.actual_on_hand), values.reason.trim()),
    onSuccess: (next) => {
      adjustForm.reset({ actual_on_hand: String(next.on_hand), reason: '' })
      setAdjustMessage('Фактический остаток скорректирован.')
      onUpdated(next)
    },
  })
  const busy = receive.isPending || writeOff.isPending || adjust.isPending

  if (!item.is_active)
    return (
      <section className="staff-inventory-panel">
        <h2>Складские операции</h2>
        <p className="staff-inventory-muted">
          Позиция неактивна. Поступление, списание и корректировка недоступны.
        </p>
      </section>
    )
  return (
    <section className="staff-inventory-actions" aria-label="Складские операции">
      <form
        className="staff-inventory-panel"
        onSubmit={receiveForm.handleSubmit((values) => {
          setReceiveMessage(undefined)
          receive.reset()
          receive.mutate(values)
        })}
        noValidate
      >
        <h2>Поступление</h2>
        <p>Увеличивает физический остаток.</p>
        {receiveMessage && (
          <p className="staff-inventory-success" role="status">
            {receiveMessage}
          </p>
        )}
        {receive.error && (
          <p className="staff-inventory-error" role="alert">
            {inventoryOperationError(receive.error)}
          </p>
        )}
        <Input
          label="Количество поступления"
          inputMode="numeric"
          error={receiveForm.formState.errors.quantity?.message}
          {...receiveForm.register('quantity')}
        />
        <Textarea
          label="Комментарий к поставке"
          rows={3}
          error={receiveForm.formState.errors.comment?.message}
          {...receiveForm.register('comment')}
        />
        <Button type="submit" loading={receive.isPending} disabled={busy}>
          Записать поступление
        </Button>
      </form>
      <form
        className="staff-inventory-panel"
        onSubmit={writeOffForm.handleSubmit((values) => {
          setWriteOffMessage(undefined)
          writeOff.reset()
          writeOff.mutate(values)
        })}
        noValidate
      >
        <h2>Списание</h2>
        <p>Можно списать не больше доступного остатка: {item.available}.</p>
        {writeOffMessage && (
          <p className="staff-inventory-success" role="status">
            {writeOffMessage}
          </p>
        )}
        {writeOff.error && (
          <p className="staff-inventory-error" role="alert">
            {inventoryOperationError(writeOff.error)}
          </p>
        )}
        <Input
          label="Количество списания"
          inputMode="numeric"
          error={writeOffForm.formState.errors.quantity?.message}
          {...writeOffForm.register('quantity')}
        />
        <Textarea
          label="Причина списания"
          rows={3}
          error={writeOffForm.formState.errors.reason?.message}
          {...writeOffForm.register('reason')}
        />
        <Button type="submit" variant="secondary" loading={writeOff.isPending} disabled={busy}>
          Записать списание
        </Button>
      </form>
      <form
        className="staff-inventory-panel"
        onSubmit={adjustForm.handleSubmit((values) => {
          setAdjustMessage(undefined)
          adjust.reset()
          adjust.mutate(values)
        })}
        noValidate
      >
        <h2>Корректировка</h2>
        <p>Укажите фактическое количество после пересчёта. В резерве: {item.reserved}.</p>
        {adjustMessage && (
          <p className="staff-inventory-success" role="status">
            {adjustMessage}
          </p>
        )}
        {adjust.error && (
          <p className="staff-inventory-error" role="alert">
            {inventoryOperationError(adjust.error)}
          </p>
        )}
        <Input
          label="Фактический остаток"
          inputMode="numeric"
          error={adjustForm.formState.errors.actual_on_hand?.message}
          {...adjustForm.register('actual_on_hand')}
        />
        <Textarea
          label="Причина корректировки"
          rows={3}
          error={adjustForm.formState.errors.reason?.message}
          {...adjustForm.register('reason')}
        />
        <Button type="submit" variant="secondary" loading={adjust.isPending} disabled={busy}>
          Скорректировать остаток
        </Button>
      </form>
    </section>
  )
}

export function StaffInventoryDetailPage() {
  const { skuId = '' } = useParams()
  const [params] = useSearchParams()
  const historyPage = readPage(params.get('history_page'))
  const validId = /^[1-9]\d*$/.test(skuId)
  const queryClient = useQueryClient()
  const inventory = useQuery({
    ...staffInventoryDetailQuery(validId ? skuId : '0'),
    enabled: validId,
  })
  const numericSkuId = validId ? Number(skuId) : 0
  const movements = useQuery({
    ...staffStockMovementsQuery(numericSkuId, historyPage, historyPageSize),
    enabled: validId && inventory.isSuccess,
  })

  const update = (next: StaffInventoryItem) => {
    queryClient.setQueryData(staffInventoryDetailKey(String(next.sku_id)), next)
    void queryClient.invalidateQueries({ queryKey: staffInventoryQueryKey, refetchType: 'none' })
    void queryClient.invalidateQueries({
      queryKey: [...staffInventoryQueryKey, 'movements', next.sku_id],
    })
    void queryClient.invalidateQueries({ queryKey: ['catalog', 'products'] })
    void queryClient.invalidateQueries({ queryKey: ['products', 'detail'] })
  }

  if (!validId || (inventory.error instanceof ApiError && inventory.error.status === 404))
    return (
      <div className="container container--narrow message-page">
        <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
        <h1>Складская позиция не найдена</h1>
        <p className="intro">Она не существует или недоступна.</p>
        <Link className="action-link" to="/staff/inventory">
          К складу
        </Link>
      </div>
    )
  if (inventory.isPending)
    return (
      <div className="container staff-inventory-detail">
        <LoadingState label="Загружаем складскую позицию…" />
      </div>
    )
  if (!inventory.data)
    return (
      <div className="container container--narrow message-page">
        <ErrorState
          title="Не удалось загрузить складскую позицию"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void inventory.refetch()
          }}
          retrying={inventory.isFetching}
        />
      </div>
    )
  const item = inventory.data
  const totalHistoryPages = movements.data ? Math.ceil(movements.data.total / historyPageSize) : 0
  const historyUrl = (page: number) => (page > 1 ? `?history_page=${page}` : '')

  return (
    <div className="container staff-inventory-detail">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Склад', to: '/staff/inventory' },
          { label: item.product_name },
        ]}
      />
      <header className="staff-inventory-detail__heading">
        <div>
          <p className="eyebrow">{item.article}</p>
          <h1>{item.product_name}</h1>
          <p>Одна карточка товара · одна учётная SKU.</p>
        </div>
        <Link className="ui-button ui-button--secondary" to={`/staff/products/${item.product_id}`}>
          Карточка товара
        </Link>
      </header>
      <section className="staff-inventory-balance" aria-label="Текущий остаток">
        <div>
          <span>Физически</span>
          <strong>{item.on_hand}</strong>
        </div>
        <div>
          <span>В резерве</span>
          <strong>{item.reserved}</strong>
        </div>
        <div className="staff-inventory-balance__available">
          <span>Доступно</span>
          <strong>{item.available}</strong>
        </div>
        <div>
          <span>Обновлено</span>
          <strong>{formatOrderDateTime(item.updated_at)}</strong>
        </div>
      </section>
      <StockActionForms item={item} onUpdated={update} />
      <section
        className="staff-inventory-panel staff-inventory-history"
        aria-labelledby="inventory-history-title"
      >
        <div className="staff-inventory-history__heading">
          <div>
            <h2 id="inventory-history-title">Журнал операций</h2>
            <p>Каждое изменение физического остатка сохраняется с основанием и сотрудником.</p>
          </div>
          {movements.data && <span>{movements.data.total}</span>}
        </div>
        {movements.isPending ? (
          <LoadingState label="Загружаем журнал…" />
        ) : !movements.data ? (
          <ErrorState
            title="Не удалось загрузить журнал"
            onRetry={() => {
              void movements.refetch()
            }}
            retrying={movements.isFetching}
          />
        ) : movements.data.total === 0 ? (
          <EmptyState
            title="Операций пока нет"
            description="Первое движение появится после поступления, списания или корректировки."
          />
        ) : (
          <>
            <ol className="staff-inventory-movements">
              {movements.data.items.map((movement) => (
                <li key={movement.id}>
                  <div>
                    <strong>{movementLabels[movement.type]}</strong>
                    <span>{formatOrderDateTime(movement.created_at)}</span>
                  </div>
                  <span
                    className={
                      movement.quantity > 0
                        ? 'staff-inventory-movements__positive'
                        : 'staff-inventory-movements__negative'
                    }
                  >
                    {movement.quantity > 0 ? '+' : ''}
                    {movement.quantity}
                  </span>
                  <p>{movement.reason}</p>
                  <p>
                    {movement.employee_name}
                    {movement.order_id ? ` · заказ №${movement.order_id}` : ''}
                  </p>
                </li>
              ))}
            </ol>
            {totalHistoryPages > 1 && (
              <nav className="staff-inventory-history__pagination" aria-label="Страницы журнала">
                {historyPage > 1 ? (
                  <Link to={historyUrl(historyPage - 1)}>← Предыдущая</Link>
                ) : (
                  <span />
                )}
                <span>Страница {historyPage}</span>
                {historyPage < totalHistoryPages ? (
                  <Link to={historyUrl(historyPage + 1)}>Следующая →</Link>
                ) : (
                  <span />
                )}
              </nav>
            )}
          </>
        )}
      </section>
    </div>
  )
}
