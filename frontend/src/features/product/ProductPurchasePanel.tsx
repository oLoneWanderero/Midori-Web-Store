import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { ProductSku } from '../../entities/product/detail'
import { addCartItem, cartQuery } from '../../entities/cart/model'
import { useCartMutation } from '../cart/useCartMutation'
import { ApiError } from '../../shared/api'
import { Button } from '../../shared/ui'

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})

export function ProductPurchasePanel({ sku }: { sku: ProductSku }) {
  const queryClient = useQueryClient()
  const cart = useQuery(cartQuery)
  const [selectedQuantity, setQuantity] = useState(1)
  const inCart = cart.data?.items.find((item) => item.sku_id === sku.id)?.quantity ?? 0
  const maxQuantity = Math.max(0, sku.max_quantity - inCart)
  const quantity = Math.min(selectedQuantity, Math.max(1, maxQuantity))
  const stockAvailable = sku.is_active && sku.available
  const quantityEnabled = stockAvailable && maxQuantity > 0 && Boolean(cart.data)
  const availability = !sku.is_active
    ? 'Товар недоступен'
    : sku.available
      ? 'В наличии'
      : 'Нет в наличии'
  const add = useCartMutation((amount: number, signal) => addCartItem(sku.id, amount, signal))
  const quantityConflict = add.error instanceof ApiError && add.error.status === 409
  const networkFailure = add.error instanceof ApiError && add.error.code === 'NETWORK_ERROR'
  const quantityControlsEnabled = quantityEnabled && !add.isPending
  const updateQuantity = (value: number) => {
    if (Number.isInteger(value)) {
      add.reset()
      setQuantity(Math.max(1, Math.min(value, maxQuantity)))
    }
  }
  const addToCart = async () => {
    try {
      await add.mutateAsync(quantity)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409)
        void queryClient.invalidateQueries({ queryKey: ['products', 'detail'] })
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
          className={`product-availability ${stockAvailable ? 'product-availability--available' : ''}`}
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
              max={Math.max(1, maxQuantity)}
              step="1"
              inputMode="numeric"
              value={quantity}
              disabled={!quantityControlsEnabled}
              onChange={(event) => updateQuantity(event.currentTarget.valueAsNumber)}
            />
            <Button
              variant="secondary"
              aria-label="Увеличить количество"
              disabled={!quantityControlsEnabled || quantity >= maxQuantity}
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
          onClick={() => void addToCart()}
        >
          Добавить в корзину
        </Button>
      </div>
      {stockAvailable && cart.data && maxQuantity === 0 && (
        <p className="product-purchase__feedback">Всё доступное количество уже в корзине.</p>
      )}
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
