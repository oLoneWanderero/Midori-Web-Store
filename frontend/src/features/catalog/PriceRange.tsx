import { priceInCents } from './price-range'
import type { PriceRangeBounds, PriceRangeValue } from './price-range'
import './price-range.css'

const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' })

export function PriceRange({
  bounds,
  value,
  onChange,
}: {
  bounds: PriceRangeBounds | null
  value: PriceRangeValue
  onChange: (value: PriceRangeValue) => void
}) {
  const lower = bounds ? (value.min ? priceInCents(value.min) : bounds.min) : 0
  const upper = bounds ? (value.max ? priceInCents(value.max) : bounds.max) : 0
  const span = bounds ? bounds.max - bounds.min : 0
  const disabled = !bounds || span === 0
  const position = (price: number) => (bounds && span > 0 ? ((price - bounds.min) / span) * 100 : 0)

  return (
    <fieldset className="catalog-price-range" disabled={disabled}>
      <legend>Цена, ₽</legend>
      <div className="catalog-price-range__values" aria-hidden="true">
        <span>
          От <strong>{bounds ? amount.format(lower / 100) : '—'}</strong>
        </span>
        <span>
          До <strong>{bounds ? amount.format(upper / 100) : '—'}</strong>
        </span>
      </div>
      <div className="catalog-price-range__slider">
        <div className="catalog-price-range__track" aria-hidden="true">
          <span style={{ left: `${position(lower)}%`, right: `${100 - position(upper)}%` }} />
        </div>
        <input
          className="catalog-price-range__control catalog-price-range__control--lower"
          type="range"
          aria-label="Цена от, ₽"
          aria-valuetext={currency.format(lower / 100)}
          aria-valuemax={upper / 100}
          min={(bounds?.min ?? 0) / 100}
          max={(bounds?.max ?? 0) / 100}
          step="0.01"
          value={lower / 100}
          data-at-max={bounds !== null && lower === bounds.max}
          onChange={(event) => {
            if (!bounds) return
            const next = Math.max(bounds.min, Math.min(priceInCents(event.target.value), upper))
            onChange({ ...value, min: next === bounds.min ? '' : (next / 100).toFixed(2) })
          }}
        />
        <input
          className="catalog-price-range__control catalog-price-range__control--upper"
          type="range"
          aria-label="Цена до, ₽"
          aria-valuetext={currency.format(upper / 100)}
          aria-valuemin={lower / 100}
          min={(bounds?.min ?? 0) / 100}
          max={(bounds?.max ?? 0) / 100}
          step="0.01"
          value={upper / 100}
          onChange={(event) => {
            if (!bounds) return
            const next = Math.min(bounds.max, Math.max(priceInCents(event.target.value), lower))
            onChange({ ...value, max: next === bounds.max ? '' : (next / 100).toFixed(2) })
          }}
        />
      </div>
      {!bounds && <p className="catalog-price-range__empty">Нет цен для выбора.</p>}
    </fieldset>
  )
}
