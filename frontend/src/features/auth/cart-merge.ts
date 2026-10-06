export type CartMergeSummary = {
  guestItemCount: number
  mergedItemCount: number
  adjustedItemCount: number
  removedItemCount: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 999

export function parseCartMergeSummary(value: unknown): CartMergeSummary {
  if (
    !isRecord(value) ||
    !count(value.guest_item_count) ||
    !count(value.merged_item_count) ||
    !count(value.adjusted_item_count) ||
    !count(value.removed_item_count)
  ) {
    throw new Error('Invalid cart merge summary')
  }
  const summary = {
    guestItemCount: value.guest_item_count,
    mergedItemCount: value.merged_item_count,
    adjustedItemCount: value.adjusted_item_count,
    removedItemCount: value.removed_item_count,
  }
  if (
    summary.mergedItemCount + summary.adjustedItemCount + summary.removedItemCount !==
    summary.guestItemCount
  ) {
    throw new Error('Invalid cart merge summary')
  }
  return summary
}

export function readCartMergeNavigationState(value: unknown): CartMergeSummary | undefined {
  if (!isRecord(value) || !isRecord(value.cartMerge)) return undefined
  const source = value.cartMerge
  try {
    const summary = parseCartMergeSummary({
      guest_item_count: source.guestItemCount,
      merged_item_count: source.mergedItemCount,
      adjusted_item_count: source.adjustedItemCount,
      removed_item_count: source.removedItemCount,
    })
    return summary.guestItemCount > 0 ? summary : undefined
  } catch {
    return undefined
  }
}
