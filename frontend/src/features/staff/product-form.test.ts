import { expect, it } from 'vitest'
import { emptyStaffProductValues, staffProductFormSchema, staffProductInput } from './product-form'

const valid = {
  ...emptyStaffProductValues,
  name: 'Крем',
  description: 'Описание',
  category_id: '1',
  brand_id: '2',
  country_of_origin: 'jp',
  manufacturer: 'Mori',
  ingredients: 'Состав',
  net_quantity: '50',
  price: '120,50',
}

it('sends a country code and preserves characteristics when editing a product', () => {
  const values = staffProductFormSchema.parse(valid)
  const input = staffProductInput(values, { Тип: 'Крем' })
  expect(input.country_of_origin).toBe('JP')
  expect(input.characteristics).toEqual({ Тип: 'Крем' })
  expect(input.sku.price).toBe('120.50')
  expect(input.sku).not.toHaveProperty('barcode')
  expect(input.sku).not.toHaveProperty('sku')
  expect(input).not.toHaveProperty('slug')
})

it('rejects a country name and a zero package quantity before submission', () => {
  expect(staffProductFormSchema.safeParse({ ...valid, country_of_origin: 'Япония' }).success).toBe(
    false,
  )
  expect(staffProductFormSchema.safeParse({ ...valid, net_quantity: '0' }).success).toBe(false)
})

it('accepts the Thai selector value and explains a missing selection', () => {
  const thai = staffProductFormSchema.parse({ ...valid, country_of_origin: 'TH' })
  expect(staffProductInput(thai).country_of_origin).toBe('TH')
  const missing = staffProductFormSchema.safeParse({ ...valid, country_of_origin: '' })
  expect(missing.success).toBe(false)
  if (!missing.success)
    expect(missing.error.issues[0]?.message).toBe('Выберите страну происхождения.')
})
