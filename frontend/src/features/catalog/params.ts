export const sortOptions = [
  { value: 'name_asc', label: 'По названию' },
  { value: 'price_asc', label: 'Сначала дешевле' },
  { value: 'price_desc', label: 'Сначала дороже' },
  { value: 'newest', label: 'Сначала новые' },
  { value: 'rating_desc', label: 'Сначала высокий рейтинг' },
  { value: 'rating_asc', label: 'Сначала низкий рейтинг' },
] as const
export const ratingOptions = [
  { value: '', label: 'Все, включая без оценок' },
  { value: '1', label: 'От 1 из 5' },
  { value: '2', label: 'От 2 из 5' },
  { value: '3', label: 'От 3 из 5' },
  { value: '4', label: 'От 4 из 5' },
  { value: '4.5', label: 'От 4,5 из 5' },
  { value: '5', label: 'От 5 из 5' },
] as const
export type CatalogParams = {
  q: string
  brand: string
  country: string
  price_min: string
  price_max: string
  rating_min: string
  in_stock: boolean
  sort: (typeof sortOptions)[number]['value']
  page: number
}
export const pageSize = 12

export function ratingValue(value: string): string {
  return /^(?:[1-4](?:\.[0-9])?|5(?:\.0)?)$/.test(value) ? value.replace(/\.0$/, '') : ''
}

export function priceValue(value: string): string | undefined {
  const text = value.trim().replace(',', '.')
  if (!text) return ''
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) return undefined
  return Number(text).toFixed(2)
}

function singleValue(search: URLSearchParams, name: string): string | undefined {
  const values = search.getAll(name)
  return values.length === 1 ? values[0] : undefined
}

export function readCatalogParams(search: URLSearchParams): CatalogParams {
  let min = priceValue(search.get('price_min') ?? '') ?? ''
  let max = priceValue(search.get('price_max') ?? '') ?? ''
  if (min && max && Number(min) > Number(max)) {
    min = ''
    max = ''
  }
  const sort =
    sortOptions.find((option) => option.value === singleValue(search, 'sort'))?.value ?? 'name_asc'
  const page = Number(search.get('page') ?? 1)
  const brand = search.get('brand') ?? ''
  const country = search.get('country') ?? ''
  return {
    q: (search.get('q') ?? '').trim().slice(0, 120),
    brand: /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(brand) ? brand : '',
    country: /^[A-Z]{2}$/.test(country) ? country : '',
    price_min: min,
    price_max: max,
    rating_min: ratingValue(singleValue(search, 'rating_min') ?? ''),
    in_stock: search.get('in_stock') === 'true',
    sort,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  }
}

export function writeCatalogParams(params: CatalogParams): URLSearchParams {
  const search = new URLSearchParams()
  for (const key of ['q', 'brand', 'country', 'price_min', 'price_max', 'rating_min'] as const)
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
    rating_min: '',
    in_stock: false,
    page: 1,
  }
}

export function categorySearch(search: URLSearchParams): string {
  const value = writeCatalogParams({ ...readCatalogParams(search), page: 1 }).toString()
  return value ? `?${value}` : ''
}
