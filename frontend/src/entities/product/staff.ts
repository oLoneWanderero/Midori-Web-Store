import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '../../shared/api'
import { privateQueryKey } from '../../shared/api/query-scopes'

export const staffProductStatuses = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const
export type StaffProductStatus = (typeof staffProductStatuses)[number]
export const staffProductUnits = ['G', 'KG', 'ML', 'L', 'PCS'] as const
export type StaffProductUnit = (typeof staffProductUnits)[number]

export type StaffProductSummary = {
  id: number
  name: string
  slug: string
  status: StaffProductStatus
  category_name: string
  brand_name: string
  sku: string
  price: string
  image_url: string | null
  updated_at: string
}

export type StaffProductImage = {
  id: number
  url: string
  alt: string
  position: number
  is_primary: boolean
}
export type StaffProduct = {
  id: number
  name: string
  slug: string
  description: string
  category_id: number
  brand_id: number
  country_of_origin: string
  manufacturer: string
  ingredients: string
  characteristics?: Record<string, string>
  status: StaffProductStatus
  updated_at: string
  sku: {
    id: number
    sku: string
    barcode: string | null
    net_quantity: string
    net_unit: StaffProductUnit
    price: string
    is_active: boolean
  }
  images: StaffProductImage[]
}

export type StaffProductPage = {
  items: StaffProductSummary[]
  total: number
  page: number
  page_size: number
}
export type StaffCatalogOptions = {
  categories: { id: number; name: string; is_active: boolean }[]
  brands: { id: number; name: string; is_active: boolean }[]
}

export type StaffProductInput = Omit<
  StaffProduct,
  'id' | 'slug' | 'status' | 'updated_at' | 'images' | 'sku'
> & {
  sku: Omit<StaffProduct['sku'], 'id' | 'sku' | 'is_active' | 'barcode'> & {
    barcode?: string | null
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max
const money = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,10}\.\d{2}$/.test(value)
const decimal = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.\d{1,3})?$/.test(value) && Number(value) > 0
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))
const safeImageUrl = (value: unknown): value is string =>
  typeof value === 'string' &&
  (/^\/[a-zA-Z0-9/_-]+(?:\.[a-zA-Z0-9]+)?$/.test(value) || /^https:\/\//.test(value))

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать данные ассортимента.')
}

function status(value: unknown): StaffProductStatus {
  if (typeof value !== 'string' || !staffProductStatuses.includes(value as StaffProductStatus))
    return invalid()
  return value as StaffProductStatus
}

function parseSummary(value: unknown): StaffProductSummary {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !text(value.name, 200) ||
    !text(value.slug, 200) ||
    !text(value.category_name, 100) ||
    !text(value.brand_name, 100) ||
    !text(value.sku, 100) ||
    !money(value.price) ||
    !(value.image_url === null || safeImageUrl(value.image_url)) ||
    !timestamp(value.updated_at)
  )
    return invalid()
  return {
    id: value.id,
    name: value.name.trim(),
    slug: value.slug,
    status: status(value.status),
    category_name: value.category_name.trim(),
    brand_name: value.brand_name.trim(),
    sku: value.sku.trim(),
    price: value.price,
    image_url: value.image_url,
    updated_at: value.updated_at,
  }
}

export function parseStaffProductPage(
  value: unknown,
  requestedPage: number,
  pageSize: number,
): StaffProductPage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    !Number.isSafeInteger(value.total) ||
    Number(value.total) < 0 ||
    value.page !== requestedPage ||
    value.page_size !== pageSize
  )
    return invalid()
  const expected = Math.min(
    pageSize,
    Math.max(0, Number(value.total) - (requestedPage - 1) * pageSize),
  )
  if (value.items.length !== expected) return invalid()
  const items = value.items.map(parseSummary)
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid()
  return { items, total: Number(value.total), page: requestedPage, page_size: pageSize }
}

export function parseStaffProduct(value: unknown): StaffProduct {
  if (
    !record(value) ||
    !positiveInteger(value.id) ||
    !text(value.name, 200) ||
    !text(value.slug, 200) ||
    typeof value.description !== 'string' ||
    value.description.length > 5000 ||
    !positiveInteger(value.category_id) ||
    !positiveInteger(value.brand_id) ||
    typeof value.country_of_origin !== 'string' ||
    !/^[A-Z]{2}$/.test(value.country_of_origin) ||
    typeof value.manufacturer !== 'string' ||
    value.manufacturer.length > 200 ||
    typeof value.ingredients !== 'string' ||
    value.ingredients.length > 5000 ||
    !timestamp(value.updated_at) ||
    !record(value.sku) ||
    !Array.isArray(value.images)
  )
    return invalid()
  const sku = value.sku
  const characteristics = value.characteristics ?? {}
  if (
    !record(characteristics) ||
    Object.keys(characteristics).length > 50 ||
    Object.entries(characteristics).some(
      ([label, content]) => !text(label, 200) || !text(content, 200),
    )
  )
    return invalid()
  if (
    !positiveInteger(sku.id) ||
    !text(sku.sku, 100) ||
    !(sku.barcode === null || text(sku.barcode, 64)) ||
    !decimal(sku.net_quantity) ||
    typeof sku.net_unit !== 'string' ||
    !staffProductUnits.includes(sku.net_unit as StaffProductUnit) ||
    !money(sku.price) ||
    typeof sku.is_active !== 'boolean'
  )
    return invalid()
  const images = value.images
    .map((image): StaffProductImage => {
      if (
        !record(image) ||
        !positiveInteger(image.id) ||
        !safeImageUrl(image.url) ||
        typeof image.alt !== 'string' ||
        image.alt.length > 300 ||
        !Number.isSafeInteger(image.position) ||
        Number(image.position) < 0 ||
        typeof image.is_primary !== 'boolean'
      )
        return invalid()
      return {
        id: image.id,
        url: image.url,
        alt: image.alt,
        position: Number(image.position),
        is_primary: image.is_primary,
      }
    })
    .sort((left, right) => left.position - right.position)
  if (
    new Set(images.map((image) => image.id)).size !== images.length ||
    images.filter((image) => image.is_primary).length > 1
  )
    return invalid()
  return {
    id: value.id,
    name: value.name.trim(),
    slug: value.slug,
    description: value.description.trim(),
    category_id: value.category_id,
    brand_id: value.brand_id,
    country_of_origin: value.country_of_origin.trim(),
    manufacturer: value.manufacturer.trim(),
    ingredients: value.ingredients.trim(),
    characteristics: characteristics as Record<string, string>,
    status: status(value.status),
    updated_at: value.updated_at,
    sku: {
      id: sku.id,
      sku: sku.sku.trim(),
      barcode: sku.barcode,
      net_quantity: sku.net_quantity,
      net_unit: sku.net_unit as StaffProductUnit,
      price: sku.price,
      is_active: sku.is_active,
    },
    images,
  }
}

export function parseStaffCatalogOptions(value: unknown): StaffCatalogOptions {
  if (!record(value) || !Array.isArray(value.categories) || !Array.isArray(value.brands))
    return invalid()
  const parseOption = (item: unknown) => {
    if (
      !record(item) ||
      !positiveInteger(item.id) ||
      !text(item.name, 100) ||
      typeof item.is_active !== 'boolean'
    )
      return invalid()
    return { id: item.id, name: item.name.trim(), is_active: item.is_active }
  }
  return { categories: value.categories.map(parseOption), brands: value.brands.map(parseOption) }
}

export const staffProductsQueryKey = [...privateQueryKey, 'staff', 'products'] as const
export const staffProductsQuery = (
  page: number,
  productStatus?: StaffProductStatus,
  search = '',
  pageSize = 10,
) =>
  queryOptions({
    queryKey: [
      ...staffProductsQueryKey,
      { page, pageSize, status: productStatus ?? 'ALL', search },
    ] as const,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
      if (productStatus) query.set('status', productStatus)
      if (search) query.set('q', search)
      return parseStaffProductPage(
        await api.request('/staff/products', { query, signal }),
        page,
        pageSize,
      )
    },
    refetchOnMount: 'always',
  })

export const staffProductQueryKey = (id: string) =>
  [...staffProductsQueryKey, 'detail', id] as const
export const staffProductQuery = (id: string) =>
  queryOptions({
    queryKey: staffProductQueryKey(id),
    queryFn: async ({ signal }) => {
      if (!/^[1-9]\d{0,18}$/.test(id))
        throw new ApiError('PRODUCT_NOT_FOUND', 'Товар не найден.', 404)
      const product = parseStaffProduct(await api.request(`/staff/products/${id}`, { signal }))
      if (String(product.id) !== id) return invalid()
      return product
    },
    refetchOnMount: 'always',
  })

export const staffCatalogOptionsQuery = queryOptions({
  queryKey: [...staffProductsQueryKey, 'options'] as const,
  queryFn: async ({ signal }) =>
    parseStaffCatalogOptions(await api.request('/staff/catalog/options', { signal })),
  staleTime: 5 * 60 * 1000,
})

export async function saveStaffProduct(input: StaffProductInput, id?: number) {
  return parseStaffProduct(
    await (id
      ? api.request(`/staff/products/${id}`, { method: 'PUT', body: input })
      : api.request('/staff/products', { method: 'POST', body: input })),
  )
}

export async function uploadStaffProductImages(productId: number, files: File[]) {
  const body = new FormData()
  files.forEach((file) => body.append('files', file))
  return parseStaffProduct(
    await api.request(`/staff/products/${productId}/images`, { method: 'POST', body }),
  )
}

export async function arrangeStaffProductImages(
  productId: number,
  imageIds: number[],
  primaryImageId: number,
) {
  return parseStaffProduct(
    await api.request(`/staff/products/${productId}/images/order`, {
      method: 'PATCH',
      body: { image_ids: imageIds, primary_image_id: primaryImageId },
    }),
  )
}

export async function deleteStaffProductImage(productId: number, imageId: number) {
  return parseStaffProduct(
    await api.request(`/staff/products/${productId}/images/${imageId}`, {
      method: 'DELETE',
    }),
  )
}

export async function changeStaffProductStatus(
  productId: number,
  command: 'publish' | 'archive' | 'restore',
) {
  const product = parseStaffProduct(
    await api.request(`/staff/products/${productId}/${command}`, { method: 'POST' }),
  )
  const expected = { publish: 'PUBLISHED', archive: 'ARCHIVED', restore: 'DRAFT' }[command]
  if (product.status !== expected) return invalid()
  return product
}

export async function deleteStaffProduct(productId: number): Promise<void> {
  await api.request(`/staff/products/${productId}`, { method: 'DELETE' })
}
