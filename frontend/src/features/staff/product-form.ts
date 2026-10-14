import { z } from 'zod'
import type { StaffProduct, StaffProductInput } from '../../entities/product/staff'
import { staffProductUnits } from '../../entities/product/staff'
import { ApiError } from '../../shared/api'

const required = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `Заполните поле «${label}».`)
    .max(max, `Поле «${label}» слишком длинное.`)

export const staffProductFormSchema = z.object({
  name: required('Название', 200),
  slug: required('Адрес товара', 200).regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Используйте строчные латинские буквы, цифры и дефисы.',
  ),
  description: z.string().trim().max(5000, 'Описание слишком длинное.'),
  category_id: z
    .string()
    .trim()
    .min(1, 'Выберите категорию.')
    .regex(/^\d+$/, 'Выберите категорию.'),
  brand_id: z.string().trim().min(1, 'Выберите бренд.').regex(/^\d+$/, 'Выберите бренд.'),
  country_of_origin: required('Страна происхождения', 2)
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Введите код страны из двух букв, например JP.'),
  manufacturer: z.string().trim().max(200, 'Название производителя слишком длинное.'),
  ingredients: z.string().trim().max(5000, 'Состав слишком длинный.'),
  sku: required('Артикул', 100),
  barcode: z
    .string()
    .trim()
    .max(64, 'Штрихкод слишком длинный.')
    .regex(/^$|^[0-9A-Za-z-]+$/, 'Проверьте штрихкод.'),
  net_quantity: required('Количество в упаковке', 20)
    .regex(/^(?:0|[1-9]\d{0,7})(?:[.,]\d{1,3})?$/, 'Введите положительное число.')
    .refine((value) => Number(value.replace(',', '.')) > 0, 'Введите число больше нуля.'),
  net_unit: z.enum(staffProductUnits, { error: 'Выберите единицу измерения.' }),
  price: required('Цена', 20).regex(
    /^(?:0|[1-9]\d{0,9})(?:[.,]\d{1,2})?$/,
    'Введите цену не меньше 0.',
  ),
})

export type StaffProductFormValues = z.infer<typeof staffProductFormSchema>

export const emptyStaffProductValues: StaffProductFormValues = {
  name: '',
  slug: '',
  description: '',
  category_id: '',
  brand_id: '',
  country_of_origin: '',
  manufacturer: '',
  ingredients: '',
  sku: '',
  barcode: '',
  net_quantity: '',
  net_unit: 'PCS',
  price: '',
}

export function staffProductValues(product: StaffProduct): StaffProductFormValues {
  return {
    name: product.name,
    slug: product.slug,
    description: product.description,
    category_id: String(product.category_id),
    brand_id: String(product.brand_id),
    country_of_origin: product.country_of_origin,
    manufacturer: product.manufacturer,
    ingredients: product.ingredients,
    sku: product.sku.sku,
    barcode: product.sku.barcode ?? '',
    net_quantity: product.sku.net_quantity,
    net_unit: product.sku.net_unit,
    price: product.sku.price,
  }
}

export function staffProductInput(
  values: StaffProductFormValues,
  characteristics: Record<string, string> = {},
): StaffProductInput {
  const money = Number(values.price.replace(',', '.')).toFixed(2)
  return {
    name: values.name.trim(),
    slug: values.slug.trim(),
    description: values.description.trim(),
    category_id: Number(values.category_id),
    brand_id: Number(values.brand_id),
    country_of_origin: values.country_of_origin.trim(),
    manufacturer: values.manufacturer.trim(),
    ingredients: values.ingredients.trim(),
    characteristics: { ...characteristics },
    sku: {
      sku: values.sku.trim(),
      barcode: values.barcode.trim() || null,
      net_quantity: values.net_quantity.replace(',', '.'),
      net_unit: values.net_unit,
      price: money,
    },
  }
}

export function staffProductError(error: unknown) {
  if (error instanceof ApiError && error.code === 'PRODUCT_HISTORY_CONFLICT')
    return 'У товара есть история заказов или складских операций. Его можно перенести в архив, но нельзя удалить.'
  if (error instanceof ApiError && error.code === 'PRODUCT_STOCK_CONFLICT')
    return 'Нельзя удалить товар, пока на складе есть остаток или резерв.'
  if (error instanceof ApiError && error.code === 'PRODUCT_RESTORE_REFERENCE_CONFLICT')
    return 'Сначала восстановите бренд и категорию товара, включая родительские категории.'
  if (error instanceof ApiError && error.code === 'PRODUCT_STATE_CONFLICT')
    return 'Состояние товара изменилось. Обновите карточку и повторите действие.'
  if (error instanceof ApiError && error.code === 'SLUG_CONFLICT')
    return 'Такой адрес товара уже используется.'
  if (error instanceof ApiError && error.code === 'SKU_CONFLICT')
    return 'Такой артикул уже используется.'
  if (error instanceof ApiError && error.code === 'PUBLISH_REQUIREMENTS')
    return 'Для публикации заполните карточку и добавьте основное изображение.'
  if (error instanceof ApiError && error.code === 'INACTIVE_REFERENCE')
    return 'Выбранные категория или бренд больше не активны.'
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось связаться с сервером. Проверьте соединение.'
  return 'Не удалось сохранить изменения. Попробуйте ещё раз.'
}

export function staffProductImageError(error: unknown, fallback: string) {
  if (error instanceof ApiError && error.code === 'PUBLISH_REQUIREMENTS')
    return 'У опубликованного товара нельзя удалить последнее изображение. Сначала перенесите товар в архив.'
  if (error instanceof ApiError && error.code === 'PRODUCT_STATE_CONFLICT')
    return 'Товар в архиве. Можно удалить изображения, но нельзя добавлять новые или менять их порядок.'
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR') return staffProductError(error)
  return fallback
}
