import { useRef, useState } from 'react'
import type { CatalogFilters, FilterOption } from '../../entities/product/catalog'
import { Button, Input, Select } from '../../shared/ui'
import { priceValue, resetFilters } from './params'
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
  const [errors, setErrors] = useState<{ min?: string; max?: string }>({})
  const minRef = useRef<HTMLInputElement>(null)
  const maxRef = useRef<HTMLInputElement>(null)
  return (
    <form
      className="catalog-filters__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const min = priceValue(String(form.get('price_min') ?? ''))
        const max = priceValue(String(form.get('price_max') ?? ''))
        const nextErrors = {
          ...(min === undefined
            ? { min: 'Введите неотрицательную цену, не более двух знаков после запятой.' }
            : {}),
          ...(max === undefined
            ? { max: 'Введите неотрицательную цену, не более двух знаков после запятой.' }
            : {}),
          ...(min && max && Number(min) > Number(max)
            ? { max: 'Цена до должна быть не меньше цены от.' }
            : {}),
        }
        setErrors(nextErrors)
        if (nextErrors.min || nextErrors.max) {
          ;(nextErrors.min ? minRef : maxRef).current?.focus()
          return
        }
        onApply({
          ...params,
          brand: String(form.get('brand') ?? ''),
          country: String(form.get('country') ?? ''),
          price_min: min ?? '',
          price_max: max ?? '',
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
      <div className="catalog-price-range">
        <Input
          ref={minRef}
          label="Цена от, ₽"
          name="price_min"
          inputMode="decimal"
          defaultValue={params.price_min}
          error={errors.min}
        />
        <Input
          ref={maxRef}
          label="Цена до, ₽"
          name="price_max"
          inputMode="decimal"
          defaultValue={params.price_max}
          error={errors.max}
        />
      </div>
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
            setErrors({})
            onApply(resetFilters(params))
          }}
        >
          Сбросить фильтры
        </Button>
      </div>
    </form>
  )
}
