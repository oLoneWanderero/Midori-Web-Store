import { describe, expect, it } from 'vitest'
import { parseCartMergeSummary, readCartMergeNavigationState } from './cart-merge'

describe('cart merge summary', () => {
  it('accepts a consistent server summary and a trusted navigation copy', () => {
    const summary = parseCartMergeSummary({
      guest_item_count: 3,
      merged_item_count: 1,
      adjusted_item_count: 1,
      removed_item_count: 1,
    })
    expect(summary).toEqual({
      guestItemCount: 3,
      mergedItemCount: 1,
      adjustedItemCount: 1,
      removedItemCount: 1,
    })
    expect(readCartMergeNavigationState({ cartMerge: summary })).toEqual(summary)
  })

  it.each([
    { guest_item_count: 2, merged_item_count: 1, adjusted_item_count: 0, removed_item_count: 0 },
    { guest_item_count: -1, merged_item_count: 0, adjusted_item_count: 0, removed_item_count: 0 },
    { guest_item_count: 1, merged_item_count: '1', adjusted_item_count: 0, removed_item_count: 0 },
  ])('rejects a malformed or inconsistent server summary', (value) => {
    expect(() => parseCartMergeSummary(value)).toThrow()
  })

  it('ignores an empty or untrusted navigation summary', () => {
    expect(
      readCartMergeNavigationState({
        cartMerge: {
          guestItemCount: 0,
          mergedItemCount: 0,
          adjustedItemCount: 0,
          removedItemCount: 0,
        },
      }),
    ).toBeUndefined()
    expect(
      readCartMergeNavigationState({
        cartMerge: {
          guestItemCount: 1,
          mergedItemCount: 100,
          adjustedItemCount: 0,
          removedItemCount: 0,
        },
      }),
    ).toBeUndefined()
  })
})
