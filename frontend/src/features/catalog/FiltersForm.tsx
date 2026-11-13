import { useState } from 'react'
import type { CatalogFilters, FilterOption } from '../../entities/product/catalog'
import { Button, Select } from '../../shared/ui'
import { ratingOptions, ratingValue, resetFilters } from './params'
import { PriceRange } from './PriceRange'
import { priceRangeBounds } from './price-range'
import type { PriceRangeValue } from './price-range'
import type { CatalogParams } from './params'

function Options({ options, selected }: { options: FilterOption[]; selected: string }) {
  return (
    <>
      <option value="">Все</option>
      {selected && !options.some((option) => option.value === selected) && (
        <option value={selected}>Выбранное значение недоступно</option>
      )}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </>
  )
}

export function FiltersForm({
  params,
  options,
  onApply,
}: {
  params: CatalogParams
  options: CatalogFilters
  onApply: (params: CatalogParams) => void
}) {
  const [prices, setPrices] = useState<PriceRangeValue>({
    min: params.price_min,
    max: params.price_max,
  })
  const bounds = priceRangeBounds(options.price_range, {
    min: params.price_min,
    max: params.price_max,
  })
  return (
    <form
      className="catalog-filters__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        onApply({
          ...params,
          brand: String(form.get('brand') ?? ''),
          country: String(form.get('country') ?? ''),
          price_min: prices.min,
          price_max: prices.max,
          rating_min: ratingValue(String(form.get('rating_min') ?? '')),
          in_stock: form.get('in_stock') === 'on',
          page: 1,
        })
      }}
    >
      <Select label="Бренд" name="brand" defaultValue={params.brand}>
        <Options options={options.brands} selected={params.brand} />
      </Select>
      <Select label="Страна" name="country" defaultValue={params.country}>
        <Options options={options.countries} selected={params.country} />
      </Select>
      <PriceRange bounds={bounds} value={prices} onChange={setPrices} />
      <Select label="Минимальный рейтинг" name="rating_min" defaultValue={params.rating_min}>
        {params.rating_min &&
          !ratingOptions.some((option) => option.value === params.rating_min) && (
            <option value={params.rating_min}>От {params.rating_min.replace('.', ',')} из 5</option>
          )}
        {ratingOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <label className="catalog-stock">
        <input name="in_stock" type="checkbox" defaultChecked={params.in_stock} />
        Только в наличии
      </label>
      <div className="catalog-filter-actions">
        <Button type="submit">Применить</Button>
        <Button
          variant="ghost"
          onClick={(event) => {
            event.currentTarget.form?.reset()
            setPrices({ min: '', max: '' })
            onApply(resetFilters(params))
          }}
        >
          Сбросить фильтры
        </Button>
      </div>
    </form>
  )
}
