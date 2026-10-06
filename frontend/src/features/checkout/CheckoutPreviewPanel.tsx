import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import type { Cart } from '../../entities/cart/model'
import { cartQueryKey } from '../../entities/cart/model'
import { ApiError } from '../../shared/api'
import { Button } from '../../shared/ui'
import { compareCheckoutPreview, previewCanBeConfirmed, previewCheckout } from './model'
import type { CheckoutPreview, CheckoutPreviewChange } from './model'

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})

type PreviewResult = { data: CheckoutPreview; changes: CheckoutPreviewChange[] }
type MonetaryChange = Extract<CheckoutPreviewChange, { kind: 'price' | 'total' }>

function formattedMoneyChange(change: MonetaryChange) {
  const before = currency.format(Number(change.before))
  const after = currency.format(Number(change.after))
  return { before, after }
}

function changeText(change: CheckoutPreviewChange) {
  switch (change.kind) {
    case 'item-added':
      return `В заказ добавлен товар «${change.name}».`
    case 'item-removed':
      return `Товар «${change.name}» удалён из заказа.`
    case 'quantity':
      return `Количество товара «${change.name}» изменилось: было ${change.before}, стало ${change.after}.`
    case 'price': {
      const { before, after } = formattedMoneyChange(change)
      return `Цена товара «${change.name}» изменилась: было ${before}, стало ${after}.`
    }
    case 'availability':
      return change.after
        ? `Товар «${change.name}» снова доступен.`
        : `Товар «${change.name}» больше недоступен.`
    case 'total': {
      const { before, after } = formattedMoneyChange(change)
      return `Итог изменился: было ${before}, стало ${after}.`
    }
  }
}

function safePreviewError(error: unknown) {
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось связаться с сервером. Проверьте соединение и повторите проверку.'
  return 'Не удалось проверить заказ. Попробуйте ещё раз.'
}

export function CheckoutPreviewPanel({
  cart,
  attemptPrepared,
  locked,
  onPreviewChange,
  onPendingChange,
}: {
  cart: Cart
  attemptPrepared: boolean
  locked: boolean
  onPreviewChange: (preview: CheckoutPreview, confirmed: boolean) => void
  onPendingChange: (pending: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [result, setResult] = useState<PreviewResult>()
  const preview = useMutation({
    mutationFn: async (reference: Cart) => ({ reference, data: await previewCheckout() }),
    onSuccess: ({ reference, data }) => {
      const changes = compareCheckoutPreview(reference, data)
      setResult({ data, changes })
      void queryClient.invalidateQueries({ queryKey: cartQueryKey, refetchType: 'none' })
      onPreviewChange(data, previewCanBeConfirmed(data) && changes.length === 0)
    },
  })
  const run = (reference: Cart) => preview.mutate(reference)
  const confirmable = result ? previewCanBeConfirmed(result.data) : false
  const confirmed = result ? confirmable && result.changes.length === 0 : false

  useEffect(() => {
    onPendingChange(preview.isPending)
    return () => onPendingChange(false)
  }, [onPendingChange, preview.isPending])

  return (
    <section className="checkout-panel checkout-preview" aria-labelledby="checkout-preview-title">
      <p className="eyebrow">ПРОВЕРКА</p>
      <h2 id="checkout-preview-title">Актуальные цены и наличие</h2>
      {!result && (
        <p className="checkout-preview__description">
          Проверим состав заказа по текущим данным магазина. Эта проверка не резервирует товары.
        </p>
      )}

      {result && confirmed && (
        <div className="checkout-preview__confirmed" role="status">
          <h3>Данные подтверждены</h3>
          <p>Цены и наличие не изменились с последней показанной версии заказа.</p>
          {attemptPrepared && <p>Контакты и состав заказа зафиксированы для оформления.</p>}
        </div>
      )}

      {result && result.changes.length > 0 && (
        <div className="checkout-preview__changes" role="alert">
          <h3>Заказ изменился</h3>
          <ul>
            {result.changes.map((change, index) => (
              <li key={`${change.kind}-${'skuId' in change ? change.skuId : 'total'}-${index}`}>
                {changeText(change)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result && !confirmable && (
        <div className="checkout-preview__blocked" role="alert">
          <h3>Оформление пока недоступно</h3>
          <p>
            {result.data.items.length === 0
              ? 'В актуальном заказе нет товаров.'
              : 'Один или несколько товаров сейчас недоступны.'}
          </p>
        </div>
      )}

      {preview.isError && (
        <p className="checkout-preview__error" role="alert">
          {safePreviewError(preview.error)}
        </p>
      )}

      {!result && (
        <Button
          className="checkout-preview__action"
          loading={preview.isPending}
          disabled={locked}
          onClick={() => run(cart)}
        >
          Проверить заказ
        </Button>
      )}
      {result && confirmed && (
        <Button
          className="checkout-preview__action"
          variant="secondary"
          loading={preview.isPending}
          disabled={locked}
          onClick={() => run(result.data)}
        >
          Проверить ещё раз
        </Button>
      )}
      {result && result.changes.length > 0 && confirmable && (
        <Button
          className="checkout-preview__action"
          loading={preview.isPending}
          disabled={locked}
          onClick={() => run(result.data)}
        >
          Принять изменения и проверить снова
        </Button>
      )}
      {result && !confirmable && (
        <div className="checkout-preview__actions">
          <Link className="ui-button ui-button--secondary" to="/cart">
            Вернуться в корзину
          </Link>
          <Button
            variant="ghost"
            loading={preview.isPending}
            disabled={locked}
            onClick={() => run(result.data)}
          >
            Проверить ещё раз
          </Button>
        </div>
      )}

      {result && (
        <p className="checkout-preview__disclaimer">
          Наличие и цена будут проверены повторно при создании заказа.
        </p>
      )}
    </section>
  )
}
