import { categoryFixture } from './categories'
import { filterFixture } from './products'

export type FixtureCategoryReference = {
  id: number
  parent_id: number | null
  slug: string
  name: string
  description: string | null
  is_active: boolean
  updated_at: string
}
export type FixtureBrandReference = {
  id: number
  slug: string
  name: string
  is_active: boolean
  updated_at: string
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const slug = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 100
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length >= 2 && value.length <= 100

export function createCatalogManagementFixture(
  productCount: (kind: 'category' | 'brand', id: number, includeArchived?: boolean) => number,
) {
  let categories: FixtureCategoryReference[] = categoryFixture.items.map((item) => ({
    ...item,
    is_active: true,
    updated_at: new Date(Date.UTC(2026, 8, 18 + item.id, 1)).toISOString(),
  }))
  let brands: FixtureBrandReference[] = filterFixture.brands.map((item, index) => ({
    id: index + 1,
    slug: item.value,
    name: item.label,
    is_active: true,
    updated_at: new Date(Date.UTC(2026, 8, 20 + index, 1)).toISOString(),
  }))
  let nextCategoryId = Math.max(...categories.map((item) => item.id)) + 1
  let nextBrandId = Math.max(...brands.map((item) => item.id)) + 1

  const error = (code: string, message: string, status: number, details?: unknown) =>
    Response.json(
      { error: { code, message, ...(details === undefined ? {} : { details }) } },
      { status },
    )
  const categoryChildren = (id: number) => categories.filter((item) => item.parent_id === id)
  const categoryDescendants = (id: number) => {
    const ids = new Set<number>()
    const pending = [id]
    while (pending.length) {
      const parent = pending.pop()!
      for (const child of categoryChildren(parent))
        if (!ids.has(child.id)) {
          ids.add(child.id)
          pending.push(child.id)
        }
    }
    return ids
  }
  const categoryValue = (category: FixtureCategoryReference) => ({
    ...category,
    product_count: productCount('category', category.id, true),
    active_children_count: categoryChildren(category.id).filter((item) => item.is_active).length,
  })
  const brandValue = (brand: FixtureBrandReference) => ({
    ...brand,
    product_count: productCount('brand', brand.id, true),
  })
  const body = (init?: RequestInit) => {
    if (typeof init?.body !== 'string') return undefined
    try {
      const value = JSON.parse(init.body) as unknown
      return record(value) ? value : undefined
    } catch {
      return undefined
    }
  }
  const parseCategoryInput = (value: Record<string, unknown> | undefined) => {
    const name = typeof value?.name === 'string' ? value.name.trim() : ''
    const categorySlug = value?.slug
    const description =
      typeof value?.description === 'string' && value.description.trim()
        ? value.description.trim()
        : null
    const parentId = value?.parent_id
    if (
      !text(name) ||
      !slug(categorySlug) ||
      (description !== null && description.length > 1000) ||
      !(
        parentId === null ||
        (typeof parentId === 'number' && Number.isSafeInteger(parentId) && parentId > 0)
      )
    )
      return undefined
    return { name, slug: categorySlug, description, parent_id: parentId as number | null }
  }
  const parseBrandInput = (value: Record<string, unknown> | undefined) => {
    const name = typeof value?.name === 'string' ? value.name.trim() : ''
    if (!text(name) || !slug(value?.slug)) return undefined
    return { name, slug: value.slug }
  }

  const handle = async (
    url: URL,
    init: RequestInit | undefined,
    role: string | undefined,
    csrfValid: boolean,
    scenario: string,
  ): Promise<Response | undefined> => {
    const categoriesRoot = url.pathname.endsWith('/admin/categories')
    const categoryCommand = url.pathname.match(/\/admin\/categories\/(\d+)\/(archive|restore)$/)
    const categoryDetail = categoryCommand
      ? null
      : url.pathname.match(/\/admin\/categories\/(\d+)$/)
    const brandsRoot = url.pathname.endsWith('/staff/brands')
    const brandCommand = url.pathname.match(/\/staff\/brands\/(\d+)\/(archive|restore)$/)
    const brandDetail = brandCommand ? null : url.pathname.match(/\/staff\/brands\/(\d+)$/)
    if (
      !categoriesRoot &&
      !categoryCommand &&
      !categoryDetail &&
      !brandsRoot &&
      !brandCommand &&
      !brandDetail
    )
      return undefined
    const categoryRequest = Boolean(categoriesRoot || categoryCommand || categoryDetail)
    if (!role) return error('AUTH_REQUIRED', 'Требуется вход.', 401)
    if (categoryRequest ? role !== 'ADMIN' : role !== 'STAFF' && role !== 'ADMIN')
      return error('FORBIDDEN', 'Недостаточно прав.', 403)
    const method = init?.method ?? 'GET'
    if (method !== 'GET' && !csrfValid)
      return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
    if (scenario === 'error') return error('UNAVAILABLE', 'Справочник временно недоступен.', 503)

    if (categoriesRoot) {
      if (method === 'GET') return Response.json({ items: categories.map(categoryValue) })
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const input = parseCategoryInput(body(init))
      if (!input) return error('VALIDATION_ERROR', 'Проверьте поля категории.', 422)
      if (categories.some((item) => item.slug === input.slug))
        return error('SLUG_CONFLICT', 'Адрес уже используется.', 409)
      if (
        input.parent_id !== null &&
        !categories.some((item) => item.id === input.parent_id && item.is_active)
      )
        return error('PARENT_INACTIVE', 'Родительская категория недоступна.', 409)
      const category: FixtureCategoryReference = {
        id: nextCategoryId++,
        ...input,
        is_active: true,
        updated_at: new Date().toISOString(),
      }
      categories = [...categories, category]
      return Response.json(categoryValue(category), { status: 201 })
    }

    if (categoryDetail) {
      const id = Number(categoryDetail[1])
      const current = categories.find((item) => item.id === id)
      if (!current) return error('CATEGORY_NOT_FOUND', 'Категория не найдена.', 404)
      if (method === 'DELETE') {
        if (categoryChildren(id).length || productCount('category', id, true))
          return error('CATEGORY_DELETE_DEPENDENCY_CONFLICT', 'Категория используется.', 409)
        categories = categories.filter((item) => item.id !== id)
        return new Response(null, { status: 204 })
      }
      if (method !== 'PUT') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const input = parseCategoryInput(body(init))
      if (!input) return error('VALIDATION_ERROR', 'Проверьте поля категории.', 422)
      if (categories.some((item) => item.id !== id && item.slug === input.slug))
        return error('SLUG_CONFLICT', 'Адрес уже используется.', 409)
      if (
        input.parent_id === id ||
        (input.parent_id !== null && categoryDescendants(id).has(input.parent_id))
      )
        return error('CATEGORY_CYCLE', 'Недопустимый родитель.', 409)
      if (
        input.parent_id !== null &&
        !categories.some((item) => item.id === input.parent_id && item.is_active)
      )
        return error('PARENT_INACTIVE', 'Родительская категория недоступна.', 409)
      const next = { ...current, ...input, updated_at: new Date().toISOString() }
      categories = categories.map((item) => (item.id === id ? next : item))
      return Response.json(categoryValue(next))
    }

    if (categoryCommand) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const id = Number(categoryCommand[1])
      const command = categoryCommand[2]
      const current = categories.find((item) => item.id === id)
      if (!current) return error('CATEGORY_NOT_FOUND', 'Категория не найдена.', 404)
      if (command === 'archive') {
        const descendants = categoryDescendants(id)
        const childCount = [...descendants].filter(
          (childId) => categories.find((item) => item.id === childId)?.is_active,
        ).length
        const linkedProducts = [id, ...descendants].reduce(
          (sum, categoryId) => sum + productCount('category', categoryId),
          0,
        )
        if (childCount > 0 || linkedProducts > 0)
          return error('CATEGORY_DEPENDENCY_CONFLICT', 'Категория используется.', 409, {
            active_children: childCount,
            active_products: linkedProducts,
          })
      } else if (
        current.parent_id !== null &&
        !categories.some((item) => item.id === current.parent_id && item.is_active)
      ) {
        return error('PARENT_INACTIVE', 'Сначала восстановите родительскую категорию.', 409)
      }
      const next = {
        ...current,
        is_active: command === 'restore',
        updated_at: new Date().toISOString(),
      }
      categories = categories.map((item) => (item.id === id ? next : item))
      return Response.json(categoryValue(next))
    }

    if (brandsRoot) {
      if (method === 'GET') {
        const page = Number(url.searchParams.get('page') ?? '1')
        const pageSize = Number(url.searchParams.get('page_size') ?? '10')
        const q = (url.searchParams.get('q') ?? '').trim().toLocaleLowerCase('ru-RU')
        if (
          !Number.isSafeInteger(page) ||
          page < 1 ||
          !Number.isSafeInteger(pageSize) ||
          pageSize < 1 ||
          pageSize > 100
        )
          return error('VALIDATION_ERROR', 'Некорректная страница.', 422)
        const source = (scenario === 'empty' ? [] : brands).filter(
          (item) => !q || `${item.name} ${item.slug}`.toLocaleLowerCase('ru-RU').includes(q),
        )
        return Response.json({
          items: source.slice((page - 1) * pageSize, page * pageSize).map(brandValue),
          total: source.length,
          page,
          page_size: pageSize,
        })
      }
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const input = parseBrandInput(body(init))
      if (!input) return error('VALIDATION_ERROR', 'Проверьте поля бренда.', 422)
      if (brands.some((item) => item.slug === input.slug))
        return error('SLUG_CONFLICT', 'Адрес уже используется.', 409)
      const brand: FixtureBrandReference = {
        id: nextBrandId++,
        ...input,
        is_active: true,
        updated_at: new Date().toISOString(),
      }
      brands = [...brands, brand]
      return Response.json(brandValue(brand), { status: 201 })
    }

    if (brandDetail) {
      const id = Number(brandDetail[1])
      const current = brands.find((item) => item.id === id)
      if (!current) return error('BRAND_NOT_FOUND', 'Бренд не найден.', 404)
      if (method === 'DELETE') {
        if (productCount('brand', id, true))
          return error('BRAND_DELETE_DEPENDENCY_CONFLICT', 'Бренд используется.', 409)
        brands = brands.filter((item) => item.id !== id)
        return new Response(null, { status: 204 })
      }
      if (method !== 'PUT') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const input = parseBrandInput(body(init))
      if (!input) return error('VALIDATION_ERROR', 'Проверьте поля бренда.', 422)
      if (brands.some((item) => item.id !== id && item.slug === input.slug))
        return error('SLUG_CONFLICT', 'Адрес уже используется.', 409)
      const next = { ...current, ...input, updated_at: new Date().toISOString() }
      brands = brands.map((item) => (item.id === id ? next : item))
      return Response.json(brandValue(next))
    }

    if (brandCommand) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const id = Number(brandCommand[1])
      const command = brandCommand[2]
      const current = brands.find((item) => item.id === id)
      if (!current) return error('BRAND_NOT_FOUND', 'Бренд не найден.', 404)
      const linkedProducts = productCount('brand', id)
      if (command === 'archive' && linkedProducts > 0)
        return error('BRAND_DEPENDENCY_CONFLICT', 'Бренд используется.', 409, {
          active_products: linkedProducts,
        })
      const next = {
        ...current,
        is_active: command === 'restore',
        updated_at: new Date().toISOString(),
      }
      brands = brands.map((item) => (item.id === id ? next : item))
      return Response.json(brandValue(next))
    }
  }

  return {
    handle,
    categories: () => categories.map((item) => ({ ...item })),
    brands: () => brands.map((item) => ({ ...item })),
    publicCategories: () => ({
      items: categories
        .filter((item) => item.is_active)
        .map((item) => ({
          id: item.id,
          parent_id: item.parent_id,
          slug: item.slug,
          name: item.name,
          description: item.description,
        })),
    }),
  }
}

export type CatalogManagementFixture = ReturnType<typeof createCatalogManagementFixture>
