export const sortOptions = [
  { value: 'name_asc', label: 'По названию' },
  { value: 'price_asc', label: 'Сначала дешевле' },
  { value: 'price_desc', label: 'Сначала дороже' },
  { value: 'newest', label: 'Сначала новые' },
] as const
export type CatalogParams = {
  q: string
  brand: string
  country: string
  price_min: string
  price_max: string
  in_stock: boolean
  sort: (typeof sortOptions)[number]['value']
  page: number
}
export const pageSize = 12

export function priceValue(value: string): string | undefined {
  const text = value.trim().replace(',', '.')
  if (!text) return ''
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) return undefined
  return Number(text).toFixed(2)
}

export function readCatalogParams(search: URLSearchParams): CatalogParams {
  let min = priceValue(search.get('price_min') ?? '') ?? ''
  let max = priceValue(search.get('price_max') ?? '') ?? ''
  if (min && max && Number(min) > Number(max)) {
    min = ''
    max = ''
  }
  const sort =
    sortOptions.find((option) => option.value === search.get('sort'))?.value ?? 'name_asc'
  const page = Number(search.get('page') ?? 1)
  const brand = search.get('brand') ?? ''
  const country = search.get('country') ?? ''
  return {
    q: (search.get('q') ?? '').trim().slice(0, 120),
    brand: /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(brand) ? brand : '',
    country: /^[A-Z]{2}$/.test(country) ? country : '',
    price_min: min,
    price_max: max,
    in_stock: search.get('in_stock') === 'true',
    sort,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  }
}

export function writeCatalogParams(params: CatalogParams): URLSearchParams {
  const search = new URLSearchParams()
  for (const key of ['q', 'brand', 'country', 'price_min', 'price_max'] as const)
    if (params[key]) search.set(key, params[key])
  if (params.in_stock) search.set('in_stock', 'true')
  if (params.sort !== 'name_asc') search.set('sort', params.sort)
  if (params.page > 1) search.set('page', String(params.page))
  return search
}

export function resetFilters(params: CatalogParams): CatalogParams {
  return {
    ...params,
    brand: '',
    country: '',
    price_min: '',
    price_max: '',
    in_stock: false,
    page: 1,
  }
}

export function categorySearch(search: URLSearchParams): string {
  const value = writeCatalogParams({ ...readCatalogParams(search), page: 1 }).toString()
  return value ? `?${value}` : ''
}
