import type { CatalogFilters } from '../../entities/product/catalog'

export type PriceRangeValue = { min: string; max: string }
export type PriceRangeBounds = { min: number; max: number }

export const priceInCents = (value: string) => Math.round(Number(value) * 100)

export function priceRangeBounds(
  range: CatalogFilters['price_range'],
  applied: PriceRangeValue,
): PriceRangeBounds | null {
  if (!range) return null
  // Preserve shared URLs whose explicit limits extend beyond current catalog prices.
  const values = [range.min, range.max, applied.min, applied.max].filter(Boolean).map(priceInCents)
  return { min: Math.min(...values), max: Math.max(...values) }
}
