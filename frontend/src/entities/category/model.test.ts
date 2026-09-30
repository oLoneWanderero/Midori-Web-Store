import { describe, expect, it } from 'vitest'
import { categoryFixture } from '../../shared/api/testing/categories'
import { categoryPath, parseCategories } from './model'

describe('category response', () => {
  it('builds a tree and ancestor path independent of parent response order', () => {
    const tree = parseCategories({ items: [...categoryFixture.items].reverse() })
    expect(tree).toHaveLength(4)
    expect(categoryPath(tree, 'cleansing')?.map((node) => node.slug)).toEqual([
      'care',
      'face',
      'cleansing',
    ])
    expect(categoryPath(tree, 'missing')).toBeUndefined()
    expect(parseCategories({ items: [] })).toEqual([])
  })

  it.each([
    null,
    { items: [{}] },
    { items: [categoryFixture.items[0], categoryFixture.items[0]] },
    { items: [{ ...categoryFixture.items[0], parent_id: 99 }] },
    { items: [{ ...categoryFixture.items[0], parent_id: 1 }] },
    {
      items: [
        { ...categoryFixture.items[0], parent_id: 2 },
        { ...categoryFixture.items[1], parent_id: 1 },
      ],
    },
    { items: [{ ...categoryFixture.items[0], slug: '../outside' }] },
  ])('rejects malformed or disconnected hierarchies (%#)', (value) => {
    expect(() => parseCategories(value)).toThrow('Не удалось прочитать разделы каталога.')
  })
})
