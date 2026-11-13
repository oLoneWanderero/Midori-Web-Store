import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { CatalogFilters } from '../../entities/product/catalog'
import { FiltersForm } from './FiltersForm'
import { readCatalogParams } from './params'

function setup(price_range: CatalogFilters['price_range'], search = '') {
  const onApply = vi.fn()
  render(
    <FiltersForm
      params={readCatalogParams(new URLSearchParams(search))}
      options={{ brands: [], countries: [], price_range }}
      onApply={onApply}
    />,
  )
  return onApply
}

describe('catalog price slider', () => {
  it('keeps the handles ordered, permits equal limits and sends exact kopecks', async () => {
    const apply = setup({ min: '0.00', max: '9999999999.99' })
    const lower = screen.getByRole('slider', { name: 'Цена от, ₽' })
    const upper = screen.getByRole('slider', { name: 'Цена до, ₽' })
    fireEvent.change(upper, { target: { value: '100.15' } })
    fireEvent.change(lower, { target: { value: '200' } })
    expect(lower).toHaveValue('100.15')
    fireEvent.change(upper, { target: { value: '1' } })
    expect(upper).toHaveValue('100.15')
    expect(apply).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(apply).toHaveBeenLastCalledWith(
      expect.objectContaining({ price_min: '100.15', price_max: '100.15' }),
    )
  })

  it('does not constrain the query when the entire range is selected', async () => {
    const apply = setup({ min: '85.00', max: '299.00' })
    fireEvent.change(screen.getByLabelText('Цена от, ₽'), { target: { value: '150' } })
    fireEvent.change(screen.getByLabelText('Цена до, ₽'), { target: { value: '200' } })
    fireEvent.change(screen.getByLabelText('Цена от, ₽'), { target: { value: '85' } })
    fireEvent.change(screen.getByLabelText('Цена до, ₽'), { target: { value: '299' } })
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ price_min: '', price_max: '' }))
  })

  it('preserves shared URL limits outside the current catalog range', async () => {
    const apply = setup({ min: '85.00', max: '299.00' }, 'price_min=10&price_max=1000')
    expect(screen.getByLabelText('Цена от, ₽')).toHaveValue('10')
    expect(screen.getByLabelText('Цена до, ₽')).toHaveValue('1000')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({ price_min: '10.00', price_max: '1000.00' }),
    )
  })

  it.each([null, { min: '0.00', max: '0.00' }])(
    'disables price selection when there is no usable range: %j',
    (range) => {
      setup(range)
      expect(screen.getByLabelText('Цена от, ₽')).toBeDisabled()
      expect(screen.getByLabelText('Цена до, ₽')).toBeDisabled()
      if (range === null) expect(screen.getByText('Нет цен для выбора.')).toBeVisible()
    },
  )
})

describe('catalog minimum rating', () => {
  it.each(['1', '2', '3', '4', '4.5', '5'])(
    'keeps %s as a draft until applying the form',
    async (value) => {
      const apply = setup(null, 'q=Чай&sort=price_desc&page=2')
      const rating = screen.getByRole('combobox', { name: 'Минимальный рейтинг' })
      expect(rating).toBeEnabled()
      expect(rating).toHaveValue('')
      await userEvent.selectOptions(rating, value)
      expect(apply).not.toHaveBeenCalled()
      await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
      expect(apply).toHaveBeenLastCalledWith(
        expect.objectContaining({ rating_min: value, q: 'Чай', sort: 'price_desc', page: 1 }),
      )
    },
  )

  it('retains a valid server threshold between the offered presets', async () => {
    const apply = setup(null, 'rating_min=4.2')
    const rating = screen.getByRole('combobox', { name: 'Минимальный рейтинг' })
    expect(rating).toHaveValue('4.2')
    expect(screen.getByRole('option', { name: 'От 4,2 из 5' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ rating_min: '4.2' }))
  })

  it('removes the threshold with other filters while retaining the search and sorting', async () => {
    const apply = setup(null, 'q=Чай&brand=aki&country=JP&rating_min=4.5&sort=rating_desc&page=2')
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(apply).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rating_min: '',
        brand: '',
        country: '',
        q: 'Чай',
        sort: 'rating_desc',
        page: 1,
      }),
    )
  })
})
