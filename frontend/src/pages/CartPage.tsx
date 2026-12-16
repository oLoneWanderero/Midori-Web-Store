import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { cartQuery, clearCart, removeCartItem, updateCartItem } from '../entities/cart/model'
import type { CartItem } from '../entities/cart/model'
import { productPlaceholderUrl } from '../entities/product/image'
import { useCartMutation } from '../features/cart/useCartMutation'
import { ApiError } from '../shared/api'
import { Breadcrumbs, Button, EmptyState, ErrorState, LoadingState } from '../shared/ui'
import './cart.css'

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})

function CartItemRow({ item }: { item: CartItem }) {
  const [imageFailed, setImageFailed] = useState(false)
  const update = useCartMutation((quantity: number, signal) =>
    updateCartItem(item.sku_id, quantity, signal),
  )
  const remove = useCartMutation((_variables, signal) => removeCartItem(item.sku_id, signal))
  const busy = update.isPending || remove.isPending
  const quantityConflict = update.error instanceof ApiError && update.error.status === 409
  const networkFailure =
    (update.error instanceof ApiError && update.error.code === 'NETWORK_ERROR') ||
    (remove.error instanceof ApiError && remove.error.code === 'NETWORK_ERROR')
  const failed = update.isError || remove.isError

  return (
    <li className={`cart-item${item.available ? '' : ' cart-item--unavailable'}`}>
      <div className="cart-item__product">
        <Link
          className="cart-item__image"
          to={`/products/${item.product_slug}`}
          aria-label={`Открыть товар «${item.name}»`}
        >
          <img
            src={!item.image_url || imageFailed ? productPlaceholderUrl : item.image_url}
            alt=""
            width="160"
            height="160"
            onError={() => setImageFailed(true)}
          />
        </Link>
        <div className="cart-item__details">
          <h2>
            <Link to={`/products/${item.product_slug}`}>{item.name}</Link>
          </h2>
          <p className="cart-item__unit-price">{currency.format(Number(item.unit_price))} за шт.</p>
          <p
            className={`cart-item__availability${item.available ? '' : ' cart-item__availability--unavailable'}`}
          >
            {item.available ? 'В наличии' : 'Нет в наличии'}
          </p>
          {failed && (
            <p className="cart-item__error" role="alert">
              {quantityConflict
                ? 'Выбранное количество недоступно. Корзина обновлена по данным магазина.'
                : networkFailure
                  ? 'Не удалось подтвердить изменение. Проверьте актуальное состояние корзины перед повторной попыткой.'
                  : 'Не удалось изменить корзину. Попробуйте ещё раз.'}
            </p>
          )}
          {update.isSuccess && (
            <p className="visually-hidden" role="status">
              Количество товара «{item.name}» обновлено.
            </p>
          )}
        </div>
      </div>
      <div className="cart-item__actions">
        <div className="cart-quantity" aria-label={`Количество товара «${item.name}»`}>
          <Button
            variant="secondary"
            aria-label={`Уменьшить количество товара «${item.name}»`}
            disabled={busy || !item.available || item.quantity === 1}
            onClick={() => update.mutate(item.quantity - 1)}
          >
            −
          </Button>
          <output aria-label="Текущее количество">{item.quantity}</output>
          <Button
            variant="secondary"
            aria-label={`Увеличить количество товара «${item.name}»`}
            disabled={busy || !item.available || item.quantity === 99}
            onClick={() => update.mutate(item.quantity + 1)}
          >
            +
          </Button>
        </div>
        <p
          className="cart-item__sum"
          aria-label={`Сумма по товару ${currency.format(Number(item.line_total))}`}
        >
          {currency.format(Number(item.line_total))}
        </p>
        <Button
          variant="ghost"
          className="cart-item__remove"
          aria-label={`Удалить товар «${item.name}» из корзины`}
          loading={remove.isPending}
          disabled={update.isPending}
          onClick={() => remove.mutate()}
        >
          Удалить
        </Button>
      </div>
    </li>
  )
}

export function CartPage() {
  const cart = useQuery(cartQuery)
  const clear = useCartMutation((_variables, signal) => clearCart(signal))
  const clearNetworkFailure =
    clear.error instanceof ApiError && clear.error.code === 'NETWORK_ERROR'

  return (
    <div className="container cart-page">
      <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: 'Корзина' }]} />
      <div className="cart-page__heading">
        <div>
          <p className="eyebrow">ВАШ ЗАКАЗ</p>
          <h1>Корзина</h1>
        </div>
        {cart.data && cart.data.items.length > 0 && <p>{cart.data.total_quantity} шт.</p>}
      </div>
      {cart.isPending && (
        <div className="cart-page__state">
          <LoadingState label="Загружаем корзину…" />
        </div>
      )}
      {cart.isError && !cart.data && (
        <div className="cart-page__state">
          <ErrorState
            title="Не удалось загрузить корзину"
            description="Проверьте соединение и попробуйте ещё раз."
            onRetry={() => {
              void cart.refetch()
            }}
            retrying={cart.isFetching}
          />
        </div>
      )}
      {cart.isRefetchError && cart.data && (
        <div className="cart-page__sync-error" role="alert">
          <p>Не удалось обновить корзину. Показаны последние загруженные данные.</p>
          <Button
            variant="secondary"
            loading={cart.isFetching}
            onClick={() => {
              void cart.refetch()
            }}
          >
            Повторить
          </Button>
        </div>
      )}
      {cart.data?.items.length === 0 && (
        <EmptyState
          title="Корзина пуста"
          description="Добавьте товары из каталога, чтобы оформить предварительный заказ."
          action={
            <Link className="ui-button ui-button--primary" to="/catalog">
              Перейти в каталог
            </Link>
          }
        />
      )}
      {cart.data && cart.data.items.length > 0 && (
        <div className="cart-content">
          <div>
            <ul className="cart-list" aria-label="Товары в корзине">
              {cart.data.items.map((item) => (
                <CartItemRow key={item.sku_id} item={item} />
              ))}
            </ul>
            <div className="cart-page__actions">
              {clear.isError && (
                <p role="alert">
                  {clearNetworkFailure
                    ? 'Не удалось подтвердить очистку. Проверьте актуальное состояние корзины перед повторной попыткой.'
                    : 'Не удалось очистить корзину. Попробуйте ещё раз.'}
                </p>
              )}
              <Button variant="secondary" loading={clear.isPending} onClick={() => clear.mutate()}>
                Очистить корзину
              </Button>
            </div>
          </div>
          <aside className="cart-summary" aria-labelledby="cart-total-title">
            <h2 id="cart-total-title">Итого</h2>
            <p className="cart-summary__total">{currency.format(Number(cart.data.total))}</p>
            <p className="cart-summary__quantity">{cart.data.total_quantity} шт.</p>
            {cart.data.items.some((item) => !item.available) ? (
              <>
                <p id="cart-checkout-warning" className="cart-summary__warning">
                  В корзине есть недоступные товары.
                </p>
                <Button
                  className="cart-summary__checkout"
                  disabled
                  aria-describedby="cart-checkout-warning"
                >
                  Перейти к оформлению
                </Button>
              </>
            ) : (
              <Link className="ui-button ui-button--primary cart-summary__checkout" to="/checkout">
                Перейти к оформлению
              </Link>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}
