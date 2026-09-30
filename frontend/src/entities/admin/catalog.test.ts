import { describe, expect, it } from 'vitest'
import { buildAdminCategoryTree, parseAdminCategories, parseStaffBrandPage } from './catalog'
import { parseAdminUserPage } from './users'

const category = (id: number, parent_id: number | null) => ({
  id,
  parent_id,
  slug: `category-${id}`,
  name: `Категория ${id}`,
  description: null,
  is_active: true,
  product_count: 0,
  active_children_count: 0,
  updated_at: '2026-09-29T00:00:00Z',
})

describe('admin contracts', () => {
  it('builds a category tree from an unordered flat response', () => {
    const items = parseAdminCategories({
      items: [category(2, 1), category(1, null), category(3, 2)],
    })
    expect(buildAdminCategoryTree(items)[0]?.children[0]?.children[0]?.id).toBe(3)
  })

  it('rejects missing parents and category cycles', () => {
    expect(() => parseAdminCategories({ items: [category(2, 99)] })).toThrow()
    const cyclic = parseAdminCategories({ items: [category(1, 2), category(2, 1)] })
    expect(() => buildAdminCategoryTree(cyclic)).toThrow()
  })

  it('validates paged brands and users', () => {
    expect(
      parseStaffBrandPage(
        {
          items: [
            {
              id: 1,
              slug: 'aki',
              name: 'Aki',
              is_active: true,
              product_count: 3,
              updated_at: '2026-09-29T00:00:00Z',
            },
          ],
          total: 1,
          page: 1,
          page_size: 10,
        },
        1,
        10,
      ).items[0]?.name,
    ).toBe('Aki')
    expect(
      parseAdminUserPage(
        {
          items: [
            {
              id: 1,
              name: 'Анна',
              email: 'anna@example.com',
              role: 'CUSTOMER',
              is_blocked: false,
              created_at: '2026-09-01T00:00:00Z',
              updated_at: '2026-09-29T00:00:00Z',
            },
          ],
          total: 1,
          page: 1,
          page_size: 10,
        },
        1,
        10,
      ).items[0]?.role,
    ).toBe('CUSTOMER')
  })
})
