import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { countryName } from '../../shared/lib/countries'
import { parseProductRating, type ProductRating } from './rating'
export type FilterOption = { value: string; label: string }
export type CatalogFilters = {
  brands: FilterOption[]
  countries: FilterOption[]
  price_range: { min: string; max: string } | null
}
export type ProductSummary = ProductRating & {
  id: number
  slug: string
  name: string
  brand: string
  country: string
  price: string
  image_url: string
  available: boolean
}
export type ProductPage = {
  items: ProductSummary[]
  total: number
  page: number
  page_size: number
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать ответ каталога.')
}
function productImageUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || /\s/.test(value)) return invalid()
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value
  try {
    if (new URL(value).protocol === 'https:') return value
  } catch {
    return invalid()
  }
  return invalid()
}

function parsePriceRange(range: unknown): CatalogFilters['price_range'] {
  if (range === null) return null
  if (
    !record(range) ||
    typeof range.min !== 'string' ||
    !/^\d{1,10}\.\d{2}$/.test(range.min) ||
    typeof range.max !== 'string' ||
    !/^\d{1,10}\.\d{2}$/.test(range.max) ||
    Number(range.min) > Number(range.max)
  )
    return invalid()
  return { min: range.min, max: range.max }
}

export function parseFilters(value: unknown): CatalogFilters {
  if (!record(value)) return invalid()
  function options(value: unknown, pattern: RegExp): FilterOption[] {
    if (!Array.isArray(value)) return invalid()
    const seen = new Set<string>()
    return (value as unknown[]).map((item) => {
      if (
        !record(item) ||
        typeof item.value !== 'string' ||
        !pattern.test(item.value) ||
        seen.has(item.value) ||
        typeof item.label !== 'string' ||
        !item.label.trim()
      )
        return invalid()
      seen.add(item.value)
      return { value: item.value, label: item.label }
    })
  }
  return {
    price_range: parsePriceRange(value.price_range),
    brands: options(value.brands, /^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    countries: options(value.countries, /^[A-Z]{2}$/).map((item) => ({
      ...item,
      label: countryName(item.label),
    })),
  }
}

export function parseProductPage(value: unknown, requestedPage: number, size: number): ProductPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    !integer(value.total) ||
    value.page !== requestedPage ||
    value.page_size !== size
  )
    return invalid()
  const expected = Math.min(size, Math.max(0, value.total - (requestedPage - 1) * size))
  if (value.items.length !== expected) return invalid()
  const seen = new Set<number>()
  const items = (value.items as unknown[]).map((item): ProductSummary => {
    if (
      !record(item) ||
      !integer(item.id) ||
      item.id === 0 ||
      seen.has(item.id) ||
      typeof item.slug !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      typeof item.brand !== 'string' ||
      typeof item.country !== 'string' ||
      typeof item.price !== 'string' ||
      !/^\d{1,10}\.\d{2}$/.test(item.price) ||
      typeof item.available !== 'boolean'
    )
      return invalid()
    seen.add(item.id)
    return {
      id: item.id,
      slug: item.slug,
      name: item.name,
      brand: item.brand,
      country: countryName(item.country),
      price: item.price,
      image_url: productImageUrl(item.image_url),
      available: item.available,
      ...parseProductRating(item),
    }
  })
  return { items, total: value.total, page: requestedPage, page_size: size }
}

export const filtersQuery = () =>
  queryOptions({
    queryKey: ['catalog', 'filters'],
    queryFn: async ({ signal }) => parseFilters(await api.request('/products/filters', { signal })),
  })

export const productsQuery = (query: string, page: number, size: number) => {
  const search = new URLSearchParams(query)
  search.set('page', String(page))
  search.set('page_size', String(size))
  search.sort()
  const canonical = search.toString()
  return queryOptions({
    queryKey: ['catalog', 'products', canonical],
    queryFn: async ({ signal }) =>
      parseProductPage(
        await api.request('/products', { query: new URLSearchParams(canonical), signal }),
        page,
        size,
      ),
  })
}
