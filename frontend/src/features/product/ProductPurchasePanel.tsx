import { useState } from 'react'
import type { ProductSku } from '../../entities/product/detail'
import { Button } from '../../shared/ui'

const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 })

export function ProductPurchasePanel({ sku }: { sku: ProductSku }) {
  const [quantity, setQuantity] = useState(1)
  const quantityEnabled = sku.is_active && sku.available
  const availability = !sku.is_active ? 'Товар недоступен' : sku.available ? 'В наличии' : 'Нет в наличии'
  const updateQuantity = (value: number) => { if (Number.isInteger(value) && value >= 1 && value <= 99) setQuantity(value) }

  return <div className="product-purchase">
    <div className="product-purchase__current" aria-live="polite">
      <p className="product-purchase__price" aria-label={`Цена ${currency.format(Number(sku.price))}`}>{currency.format(Number(sku.price))}</p>
      <p className={`product-availability ${quantityEnabled ? 'product-availability--available' : ''}`}><span aria-hidden="true" />{availability}</p>
    </div>
    <dl className="product-purchase__facts"><div><dt>Артикул</dt><dd>{sku.sku}</dd></div></dl>
    <div className="product-purchase__actions">
      <div className="quantity-selector">
        <label htmlFor="product-quantity">Количество</label>
        <div className="quantity-selector__control">
          <Button variant="secondary" aria-label="Уменьшить количество" disabled={!quantityEnabled || quantity === 1} onClick={() => updateQuantity(quantity - 1)}>−</Button>
          <input id="product-quantity" className="ui-control" type="number" min="1" max="99" step="1" inputMode="numeric" value={quantity} disabled={!quantityEnabled} onChange={(event) => updateQuantity(event.currentTarget.valueAsNumber)} />
          <Button variant="secondary" aria-label="Увеличить количество" disabled={!quantityEnabled || quantity === 99} onClick={() => updateQuantity(quantity + 1)}>+</Button>
        </div>
      </div>
      <Button className="product-purchase__submit" disabled>Добавить в корзину</Button>
    </div>
  </div>
}
