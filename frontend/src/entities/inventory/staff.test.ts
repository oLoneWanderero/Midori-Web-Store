import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api'
import {
  parseStaffInventoryItem,
  parseStaffInventoryPage,
  parseStaffStockMovementPage,
} from './staff'

const inventory = {
  sku_id: 11,
  product_id: 1,
  product_name: 'Пенка для умывания Aki',
  product_slug: 'facial-cleansing-foam-aki-1',
  image_url: '/images/products/care.jpg',
  article: 'MID-001',
  is_active: true,
  on_hand: 12,
  reserved: 2,
  available: 10,
  updated_at: '2026-09-29T04:00:00Z',
}

describe('staff inventory contracts', () => {
  it('accepts consistent stock balances and pages', () => {
    expect(parseStaffInventoryItem(inventory)).toMatchObject({ sku_id: 11, available: 10 })
    expect(
      parseStaffInventoryPage({ items: [inventory], total: 1, page: 1, page_size: 10 }, 1, 10)
        .items,
    ).toHaveLength(1)
  })

  it('rejects a server-computed available balance mismatch', () => {
    expect(() => parseStaffInventoryItem({ ...inventory, available: 11 })).toThrow(ApiError)
  })

  it('validates signed stock movements for the requested SKU', () => {
    const page = parseStaffStockMovementPage(
      {
        items: [
          {
            id: 1,
            sku_id: 11,
            type: 'WRITE_OFF',
            quantity: -2,
            employee_name: 'Ирина Морозова',
            order_id: null,
            reason: 'Повреждение',
            created_at: '2026-09-29T05:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        page_size: 10,
      },
      11,
      1,
      10,
    )
    expect(page.items[0]).toMatchObject({ type: 'WRITE_OFF', quantity: -2 })
    expect(() =>
      parseStaffStockMovementPage(
        { ...page, items: [{ ...page.items[0], quantity: 0 }] },
        11,
        1,
        10,
      ),
    ).toThrow(ApiError)
  })
})
