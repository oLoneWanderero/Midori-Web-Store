import { ApiError } from '../../shared/api/errors'

// Provisional read model until the backend publishes OpenAPI.
export type Category = {
  id: number
  parent_id: number | null
  slug: string
  name: string
  description: string | null
}
export type CategoryNode = Category & { children: CategoryNode[] }

function invalid(): never {
  throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать разделы каталога.')
}

export function parseCategories(value: unknown): CategoryNode[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('items' in value) ||
    !Array.isArray(value.items)
  )
    return invalid()
  const byId = new Map<number, CategoryNode>()
  const slugs = new Set<string>()
  for (const item of value.items as unknown[]) {
    if (typeof item !== 'object' || item === null) return invalid()
    const row = item as Record<string, unknown>
    if (
      typeof row.id !== 'number' ||
      !Number.isSafeInteger(row.id) ||
      row.id <= 0 ||
      (row.parent_id !== null &&
        (typeof row.parent_id !== 'number' ||
          !Number.isSafeInteger(row.parent_id) ||
          row.parent_id <= 0)) ||
      typeof row.slug !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.slug) ||
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      (row.description !== null && typeof row.description !== 'string') ||
      byId.has(row.id) ||
      slugs.has(row.slug)
    )
      return invalid()
    byId.set(row.id, {
      id: row.id,
      parent_id: row.parent_id as number | null,
      slug: row.slug,
      name: row.name,
      description: row.description,
      children: [],
    })
    slugs.add(row.slug)
  }
  const roots: CategoryNode[] = []
  for (const node of byId.values()) {
    if (node.parent_id === null) roots.push(node)
    else {
      const parent = byId.get(node.parent_id)
      if (!parent) return invalid()
      parent.children.push(node)
    }
  }
  // Every node must be reachable from a root; disconnected cycles are invalid.
  const pending = [...roots]
  let visited = 0
  while (pending.length) {
    const node = pending.pop()!
    visited += 1
    pending.push(...node.children)
  }
  if (visited !== byId.size) return invalid()
  return roots
}

export function categoryPath(nodes: CategoryNode[], slug: string): CategoryNode[] | undefined {
  for (const node of nodes) {
    if (node.slug === slug) return [node]
    const childPath = categoryPath(node.children, slug)
    if (childPath) return [node, ...childPath]
  }
}

export function categoryUrl(slug: string) {
  return `/catalog/${encodeURIComponent(slug)}`
}
