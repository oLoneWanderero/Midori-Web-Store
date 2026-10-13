import { useState } from 'react'
import type { ProductSku } from '../../entities/product/detail'
import { addCartItem } from '../../entities/cart/model'
import { useCartMutation } from '../cart/useCartMutation'
import { ApiError } from '../../shared/api'
import { Button } from '../../shared/ui'

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})

export function ProductPurchasePanel({ sku }: { sku: ProductSku }) {
  const [quantity, setQuantity] = useState(1)
  const quantityEnabled = sku.is_active && sku.available
  const availability = !sku.is_active
    ? 'Товар недоступен'
    : sku.available
      ? 'В наличии'
      : 'Нет в наличии'
  const add = useCartMutation((_variables, signal) => addCartItem(sku.id, quantity, signal))
  const quantityConflict = add.error instanceof ApiError && add.error.status === 409
  const networkFailure = add.error instanceof ApiError && add.error.code === 'NETWORK_ERROR'
  const quantityControlsEnabled = quantityEnabled && !add.isPending
  const updateQuantity = (value: number) => {
    if (Number.isInteger(value) && value >= 1 && value <= 99) {
      add.reset()
      setQuantity(value)
    }
  }

  return (
    <div className="product-purchase">
      <div className="product-purchase__current" aria-live="polite">
        <p
          className="product-purchase__price"
          aria-label={`Цена ${currency.format(Number(sku.price))}`}
        >
          {currency.format(Number(sku.price))}
        </p>
        <p
          className={`product-availability ${quantityEnabled ? 'product-availability--available' : ''}`}
        >
          <span aria-hidden="true" />
          {availability}
        </p>
      </div>
      <dl className="product-purchase__facts">
        <div>
          <dt>Артикул</dt>
          <dd>{sku.sku}</dd>
        </div>
      </dl>
      <div className="product-purchase__actions">
        <div className="quantity-selector">
          <label htmlFor="product-quantity">Количество</label>
          <div className="quantity-selector__control">
            <Button
              variant="secondary"
              aria-label="Уменьшить количество"
              disabled={!quantityControlsEnabled || quantity === 1}
              onClick={() => updateQuantity(quantity - 1)}
            >
              −
            </Button>
            <input
              id="product-quantity"
              className="ui-control"
              type="number"
              min="1"
              max="99"
              step="1"
              inputMode="numeric"
              value={quantity}
              disabled={!quantityControlsEnabled}
              onChange={(event) => updateQuantity(event.currentTarget.valueAsNumber)}
            />
            <Button
              variant="secondary"
              aria-label="Увеличить количество"
              disabled={!quantityControlsEnabled || quantity === 99}
              onClick={() => updateQuantity(quantity + 1)}
            >
              +
            </Button>
          </div>
        </div>
        <Button
          className="product-purchase__submit"
          loading={add.isPending}
          disabled={!quantityEnabled}
          onClick={() => add.mutate()}
        >
          Добавить в корзину
        </Button>
      </div>
      {add.isSuccess && (
        <p className="product-purchase__feedback" role="status">
          Товар добавлен в корзину.
        </p>
      )}
      {add.isError && (
        <p className="product-purchase__feedback product-purchase__feedback--error" role="alert">
          {quantityConflict
            ? 'Количество или наличие изменилось. Проверьте корзину и попробуйте ещё раз.'
            : networkFailure
              ? 'Не удалось подтвердить добавление. Проверьте корзину перед повторной попыткой.'
              : 'Не удалось добавить товар. Попробуйте ещё раз.'}
        </p>
      )}
    </div>
  )
}
