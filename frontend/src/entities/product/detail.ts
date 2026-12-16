import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { countryName } from '../../shared/lib/countries'
import { parseProductRating, type ProductRating } from './rating'
export const productSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export type NetUnit = 'G' | 'KG' | 'ML' | 'L' | 'PCS'
export type ProductImage = { id: number; url: string; alt: string; is_primary: boolean }
export type ProductSku = {
  id: number
  sku: string
  net_quantity: string
  net_unit: NetUnit
  price: string
  available: boolean
  max_quantity: number
  is_active: boolean
}
export type ProductDetail = ProductRating & {
  id: number
  slug: string
  name: string
  brand: string
  country: string
  manufacturer: string
  description: string
  ingredients: string
  category: { slug: string; name: string }
  images: ProductImage[]
  sku: ProductSku
  characteristics: { label: string; value: string }[]
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const money = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,10}\.\d{2}$/.test(value)
const quantity = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,8}(?:\.\d{1,3})?$/.test(value) && Number(value) > 0
const units = new Set<NetUnit>(['G', 'KG', 'ML', 'L', 'PCS'])
function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные товара.')
}
function imageUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || /\s/.test(value)) return invalid()
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return value
  } catch {
    return invalid()
  }
  return invalid()
}

export function parseProductDetail(value: unknown): ProductDetail {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !text(value.slug) ||
    !productSlugPattern.test(value.slug) ||
    !text(value.name) ||
    !text(value.brand) ||
    !text(value.country) ||
    typeof value.manufacturer !== 'string' ||
    typeof value.description !== 'string' ||
    typeof value.ingredients !== 'string' ||
    !record(value.category) ||
    !text(value.category.slug) ||
    !productSlugPattern.test(value.category.slug) ||
    !text(value.category.name) ||
    !Array.isArray(value.images) ||
    !record(value.sku) ||
    !Array.isArray(value.characteristics)
  )
    return invalid()

  const imageIds = new Set<number>()
  let primaryImages = 0
  const images = (value.images as unknown[]).map((item): ProductImage => {
    if (
      !record(item) ||
      !positiveInteger(item.id) ||
      imageIds.has(item.id) ||
      typeof item.alt !== 'string' ||
      typeof item.is_primary !== 'boolean'
    )
      return invalid()
    imageIds.add(item.id)
    if (item.is_primary) primaryImages += 1
    return { id: item.id, url: imageUrl(item.url), alt: item.alt, is_primary: item.is_primary }
  })
  if (primaryImages > 1) return invalid()
  images.sort((left, right) => Number(right.is_primary) - Number(left.is_primary))

  const item = value.sku
  if (
    !positiveInteger(item.id) ||
    !text(item.sku) ||
    item.sku !== item.sku.trim() ||
    item.sku.length > 100 ||
    !quantity(item.net_quantity) ||
    typeof item.net_unit !== 'string' ||
    !units.has(item.net_unit as NetUnit) ||
    !money(item.price) ||
    typeof item.available !== 'boolean' ||
    typeof item.max_quantity !== 'number' ||
    !Number.isSafeInteger(item.max_quantity) ||
    item.max_quantity < 0 ||
    item.max_quantity > 99 ||
    item.available !== item.max_quantity > 0 ||
    typeof item.is_active !== 'boolean'
  )
    return invalid()
  const sku: ProductSku = {
    id: item.id,
    sku: item.sku,
    net_quantity: item.net_quantity,
    net_unit: item.net_unit as NetUnit,
    price: item.price,
    available: item.available,
    max_quantity: item.max_quantity,
    is_active: item.is_active,
  }

  const labels = new Set<string>()
  const characteristics = (value.characteristics as unknown[]).map((item) => {
    if (!record(item) || !text(item.label) || labels.has(item.label) || !text(item.value))
      return invalid()
    labels.add(item.label)
    return { label: item.label, value: item.value }
  })

  return {
    id: value.id,
    slug: value.slug,
    name: value.name,
    brand: value.brand,
    country: countryName(value.country),
    manufacturer: value.manufacturer,
    description: value.description,
    ingredients: value.ingredients,
    category: { slug: value.category.slug, name: value.category.name },
    images,
    sku,
    characteristics,
    ...parseProductRating(value),
  }
}

export const productDetailQuery = (slug: string) =>
  queryOptions({
    queryKey: ['products', 'detail', slug],
    queryFn: async ({ signal }) => {
      if (!productSlugPattern.test(slug))
        throw new ApiError('PRODUCT_NOT_FOUND', 'Товар не найден.', 404)
      return parseProductDetail(await api.request(`/products/${slug}`, { signal }))
    },
  })
