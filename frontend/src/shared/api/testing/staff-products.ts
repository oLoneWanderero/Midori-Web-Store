import { filterFixture, productFixtures } from './products'
import type { FixtureProduct } from './products'
import type { CatalogManagementFixture } from './catalog-management'

type Status = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'
type StaffImage = { id: number; url: string; alt: string; position: number; is_primary: boolean }
export type FixtureStaffProduct = {
  id: number
  name: string
  slug: string
  description: string
  category_id: number
  brand_id: number
  country_of_origin: string
  country_code: string
  manufacturer: string
  ingredients: string
  characteristics: Record<string, string>
  status: Status
  updated_at: string
  sku: {
    id: number
    sku: string
    barcode: string | null
    net_quantity: string
    net_unit: 'G' | 'KG' | 'ML' | 'L' | 'PCS'
    price: string
    is_active: boolean
  }
  images: StaffImage[]
}

const money = (value: unknown) =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)
    ? Number(value).toFixed(2)
    : undefined
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function seededProducts(references: CatalogManagementFixture): FixtureStaffProduct[] {
  return productFixtures.map((product) => {
    const detailCategory = references
      .categories()
      .find((category) => category.slug === product.category)!
    const brand = references.brands().find((item) => item.slug === product.brand_slug)!
    const productPackage = product.template.package
    const status: Status = 'PUBLISHED'
    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      description: product.template.description,
      category_id: detailCategory.id,
      brand_id: brand.id,
      country_of_origin: product.country_code,
      country_code: product.country_code,
      manufacturer: `${product.brand} Goods`,
      ingredients: product.template.ingredients,
      characteristics: Object.fromEntries(
        product.template.characteristics.map((item) => [item.label, item.value]),
      ),
      status,
      updated_at: new Date(Date.UTC(2026, 8, 20 + (product.id % 9), 4, 0)).toISOString(),
      sku: {
        id: product.id * 10 + 1,
        sku: `MID-${String(product.id).padStart(3, '0')}`,
        barcode: null,
        net_quantity: productPackage[0],
        net_unit: productPackage[1] as FixtureStaffProduct['sku']['net_unit'],
        price: product.price,
        is_active: product.active,
      },
      images: [
        {
          id: product.id * 10 + 1,
          url: product.image_url,
          alt: `${product.name} — основной вид`,
          position: 0,
          is_primary: true,
        },
      ],
    }
  })
}

export function createStaffProductFixture(
  references: CatalogManagementFixture,
  deletionIssue?: (skuId: number) => string | undefined,
) {
  let products = seededProducts(references)
  let nextProductId = 31
  let nextImageId = 1000

  const categoryName = (id: number) =>
    references.categories().find((item) => item.id === id)?.name ?? 'Без категории'
  const brandName = (id: number) =>
    references.brands().find((item) => item.id === id)?.name ?? 'Без бренда'
  const current = (id: number) => products.find((product) => product.id === id)
  const conflict = (code: string, message: string, field?: string) =>
    Response.json(
      {
        error: {
          code,
          message,
          ...(field ? { details: { fields: { [field]: 'ALREADY_EXISTS' } } } : {}),
        },
      },
      { status: 409 },
    )
  const validation = (message: string) =>
    Response.json({ error: { code: 'VALIDATION_ERROR', message } }, { status: 422 })

  const generateArticle = () => {
    let article: string
    do {
      const random = crypto.getRandomValues(new Uint32Array(1))[0]!
      article = `MID-${String(random % 1_000_000).padStart(6, '0')}`
    } while (products.some((product) => product.sku.sku === article))
    return article
  }

  const parseInput = (
    body: unknown,
    existing?: FixtureStaffProduct,
  ): FixtureStaffProduct | undefined => {
    if (!record(body) || !record(body.sku)) return undefined
    if ('slug' in body || 'sku' in body.sku) return undefined
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const slug = existing?.slug ?? String(nextProductId)
    const description = typeof body.description === 'string' ? body.description.trim() : ''
    const categoryId = Number(body.category_id)
    const brandId = Number(body.brand_id)
    const country = typeof body.country_of_origin === 'string' ? body.country_of_origin.trim() : ''
    const manufacturer = typeof body.manufacturer === 'string' ? body.manufacturer.trim() : ''
    const ingredients = typeof body.ingredients === 'string' ? body.ingredients.trim() : ''
    const skuCode = existing?.sku.sku ?? generateArticle()
    const barcode =
      body.sku.barcode === undefined
        ? (existing?.sku.barcode ?? null)
        : typeof body.sku.barcode === 'string' && body.sku.barcode.trim()
          ? body.sku.barcode.trim()
          : null
    const quantity = typeof body.sku.net_quantity === 'string' ? body.sku.net_quantity : ''
    const unit = body.sku.net_unit
    const price = money(body.sku.price)
    if (
      !name ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      !references.categories().some((item) => item.id === categoryId) ||
      !references.brands().some((item) => item.id === brandId) ||
      !/^[A-Z]{2}$/.test(country) ||
      !skuCode ||
      !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,3})?$/.test(quantity) ||
      Number(quantity) <= 0 ||
      !['G', 'KG', 'ML', 'L', 'PCS'].includes(String(unit)) ||
      !price
    )
      return undefined
    const countryCode = country
    return {
      id: existing?.id ?? nextProductId,
      name,
      slug,
      description,
      category_id: categoryId,
      brand_id: brandId,
      country_of_origin: country,
      country_code: countryCode,
      manufacturer,
      ingredients,
      characteristics: record(body.characteristics)
        ? (body.characteristics as Record<string, string>)
        : {},
      status: existing?.status ?? 'DRAFT',
      updated_at: new Date().toISOString(),
      sku: {
        id: existing?.sku.id ?? nextProductId * 10 + 1,
        sku: skuCode,
        barcode,
        net_quantity: quantity,
        net_unit: unit as FixtureStaffProduct['sku']['net_unit'],
        price,
        is_active: existing?.sku.is_active ?? true,
      },
      images: existing?.images ?? [],
    }
  }

  const handle = async (
    url: URL,
    init: RequestInit | undefined,
    role: string | undefined,
    csrfValid: boolean,
    scenario: string,
  ): Promise<Response | undefined> => {
    const root = url.pathname.endsWith('/staff/products')
    const options = url.pathname.endsWith('/staff/catalog/options')
    const imageOrder = url.pathname.match(/\/staff\/products\/(\d+)\/images\/order$/)
    const imageDelete = url.pathname.match(/\/staff\/products\/(\d+)\/images\/(\d+)$/)
    const images =
      imageOrder || imageDelete ? null : url.pathname.match(/\/staff\/products\/(\d+)\/images$/)
    const command = url.pathname.match(/\/staff\/products\/(\d+)\/(publish|archive|restore)$/)
    const detail =
      images || imageOrder || imageDelete || command
        ? null
        : url.pathname.match(/\/staff\/products\/(\d+)$/)
    if (!root && !options && !images && !imageOrder && !imageDelete && !command && !detail)
      return undefined
    if (role !== 'STAFF' && role !== 'ADMIN')
      return Response.json(
        { error: { code: role ? 'FORBIDDEN' : 'AUTH_REQUIRED', message: 'Недостаточно прав.' } },
        { status: role ? 403 : 401 },
      )
    const method = init?.method ?? 'GET'
    if (method !== 'GET' && !csrfValid)
      return Response.json(
        { error: { code: 'CSRF_INVALID', message: 'Защитная сессия недействительна.' } },
        { status: 403 },
      )
    if (scenario === 'error')
      return Response.json(
        { error: { code: 'UNAVAILABLE', message: 'Ассортимент временно недоступен.' } },
        { status: 503 },
      )
    if (options) {
      if (method !== 'GET') return validation('Метод не поддерживается.')
      return Response.json({
        categories: references
          .categories()
          .map(({ id, name, is_active }) => ({ id, name, is_active })),
        brands: references.brands().map(({ id, name, is_active }) => ({ id, name, is_active })),
      })
    }
    if (root) {
      if (method === 'GET') {
        const page = Number(url.searchParams.get('page') ?? '1')
        const pageSize = Number(url.searchParams.get('page_size') ?? '10')
        const status = url.searchParams.get('status')
        const q = (url.searchParams.get('q') ?? '').toLocaleLowerCase('ru-RU')
        if (
          !Number.isSafeInteger(page) ||
          page < 1 ||
          !Number.isSafeInteger(pageSize) ||
          pageSize < 1 ||
          pageSize > 100 ||
          (status && !['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(status))
        )
          return validation('Некорректные параметры списка.')
        const filtered = (scenario === 'empty' ? [] : products).filter(
          (item) =>
            (!status || item.status === status) &&
            (!q || `${item.name} ${item.sku.sku}`.toLocaleLowerCase('ru-RU').includes(q)),
        )
        const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((item) => ({
          id: item.id,
          name: item.name,
          slug: item.slug,
          status: item.status,
          category_name: categoryName(item.category_id),
          brand_name: brandName(item.brand_id),
          sku: item.sku.sku,
          price: item.sku.price,
          image_url: item.images.find((image) => image.is_primary)?.url ?? null,
          updated_at: item.updated_at,
        }))
        return Response.json({ items, total: filtered.length, page, page_size: pageSize })
      }
      if (method === 'POST') {
        const parsed = parseInput(
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        )
        if (!parsed) return validation('Проверьте поля товара.')
        if (products.some((item) => item.slug === parsed.slug))
          return conflict('SLUG_CONFLICT', 'Адрес уже используется.', 'slug')
        if (products.some((item) => item.sku.sku === parsed.sku.sku))
          return conflict('SKU_CONFLICT', 'Артикул уже используется.', 'sku')
        products = [parsed, ...products]
        nextProductId += 1
        return Response.json(parsed, { status: 201 })
      }
    }
    const productId = Number((images || imageOrder || imageDelete || command || detail)?.[1])
    const product = current(productId)
    if (!product)
      return Response.json(
        { error: { code: 'PRODUCT_NOT_FOUND', message: 'Товар не найден.' } },
        { status: 404 },
      )
    if (detail) {
      if (method === 'GET') return Response.json(product)
      if (method === 'DELETE') {
        const issue = deletionIssue?.(product.sku.id)
        if (issue) return conflict(issue, 'Товар используется.')
        products = products.filter((item) => item.id !== productId)
        return new Response(null, { status: 204 })
      }
      if (method === 'PUT') {
        const parsed = parseInput(
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
          product,
        )
        if (!parsed) return validation('Проверьте поля товара.')
        if (products.some((item) => item.id !== productId && item.slug === parsed.slug))
          return conflict('SLUG_CONFLICT', 'Адрес уже используется.', 'slug')
        if (products.some((item) => item.id !== productId && item.sku.sku === parsed.sku.sku))
          return conflict('SKU_CONFLICT', 'Артикул уже используется.', 'sku')
        products = products.map((item) => (item.id === productId ? parsed : item))
        return Response.json(parsed)
      }
    }
    if (images) {
      if (method !== 'POST' || !(init?.body instanceof FormData))
        return validation('Передайте изображения.')
      const files = init.body
        .getAll('files')
        .filter((value): value is File => value instanceof File)
      if (files.length === 0 || files.length > 8)
        return validation('Выберите от 1 до 8 изображений.')
      const firstPosition = product.images.length
      const uploaded = files.map((file, index): StaffImage => ({
        id: nextImageId++,
        url: '/images/product-placeholder.svg',
        alt: file.name.replace(/\.[^.]+$/, ''),
        position: firstPosition + index,
        is_primary: product.images.length === 0 && index === 0,
      }))
      const next = {
        ...product,
        images: [...product.images, ...uploaded],
        updated_at: new Date().toISOString(),
      }
      products = products.map((item) => (item.id === productId ? next : item))
      return Response.json(next, { status: 201 })
    }
    if (imageOrder) {
      if (method !== 'PATCH' || typeof init?.body !== 'string')
        return validation('Проверьте порядок изображений.')
      const body = JSON.parse(init.body) as { image_ids?: unknown; primary_image_id?: unknown }
      if (
        !Array.isArray(body.image_ids) ||
        body.image_ids.length !== product.images.length ||
        new Set(body.image_ids).size !== product.images.length ||
        !body.image_ids.every((id) => product.images.some((image) => image.id === id)) ||
        !body.image_ids.includes(body.primary_image_id)
      )
        return validation('Проверьте порядок изображений.')
      const next = {
        ...product,
        images: body.image_ids.map((id, position) => ({
          ...product.images.find((image) => image.id === id)!,
          position,
          is_primary: id === body.primary_image_id,
        })),
        updated_at: new Date().toISOString(),
      }
      products = products.map((item) => (item.id === productId ? next : item))
      return Response.json(next)
    }
    if (imageDelete) {
      if (method !== 'DELETE') return validation('Метод не поддерживается.')
      const imageId = Number(imageDelete[2])
      if (!product.images.some((image) => image.id === imageId))
        return Response.json(
          { error: { code: 'IMAGE_NOT_FOUND', message: 'Изображение не найдено.' } },
          { status: 404 },
        )
      const remaining = product.images
        .filter((image) => image.id !== imageId)
        .map((image, position) => ({ ...image, position }))
      if (remaining.length > 0 && !remaining.some((image) => image.is_primary))
        remaining[0] = { ...remaining[0]!, is_primary: true }
      const next = { ...product, images: remaining, updated_at: new Date().toISOString() }
      products = products.map((item) => (item.id === productId ? next : item))
      return Response.json(next)
    }
    if (command) {
      if (method !== 'POST') return validation('Метод не поддерживается.')
      const action = command[2]
      if (action === 'restore') {
        if (product.status !== 'ARCHIVED')
          return conflict('PRODUCT_STATE_CONFLICT', 'Состояние изменилось.')
        let category = references.categories().find((item) => item.id === product.category_id)
        const visited = new Set<number>()
        while (category?.is_active && !visited.has(category.id)) {
          visited.add(category.id)
          if (category.parent_id === null) break
          category = references.categories().find((item) => item.id === category!.parent_id)
        }
        if (
          !category?.is_active ||
          !references.brands().find((item) => item.id === product.brand_id)?.is_active
        )
          return conflict('PRODUCT_RESTORE_REFERENCE_CONFLICT', 'Справочник в архиве.')
      }
      if (action === 'publish' && product.status !== 'DRAFT')
        return conflict('PRODUCT_STATE_CONFLICT', 'Состояние изменилось.')
      if (
        action === 'publish' &&
        (!product.description.trim() ||
          !product.sku.is_active ||
          !references
            .categories()
            .some((item) => item.id === product.category_id && item.is_active) ||
          !references.brands().some((item) => item.id === product.brand_id && item.is_active))
      )
        return conflict('PUBLISH_REQUIREMENTS', 'Товар не готов к публикации.')
      if (action === 'archive' && product.status === 'ARCHIVED')
        return conflict('PRODUCT_STATE_CONFLICT', 'Состояние изменилось.')
      const next = {
        ...product,
        status: (action === 'publish'
          ? 'PUBLISHED'
          : action === 'restore'
            ? 'DRAFT'
            : 'ARCHIVED') as Status,
        sku: { ...product.sku, is_active: action !== 'archive' },
        updated_at: new Date().toISOString(),
      }
      products = products.map((item) => (item.id === productId ? next : item))
      return Response.json(next)
    }
    return validation('Метод не поддерживается.')
  }

  const publicProducts = (stockAvailable?: (skuId: number) => boolean): FixtureProduct[] =>
    products
      .filter((product) => product.status === 'PUBLISHED')
      .map((product) => {
        const category = references.categories().find((item) => item.id === product.category_id)!
        const brand = references.brands().find((item) => item.id === product.brand_id)!
        return {
          id: product.id,
          slug: product.slug,
          article: product.sku.sku,
          name: product.name,
          brand: brand.name,
          brand_slug: brand.slug,
          country:
            filterFixture.countries.find((item) => item.value === product.country_code)?.label ??
            product.country_code,
          country_code: product.country_code,
          category: category.slug,
          price: product.sku.price,
          image_url:
            product.images.find((image) => image.is_primary)?.url ??
            '/images/product-placeholder.svg',
          available: product.sku.is_active && (stockAvailable?.(product.sku.id) ?? true),
          active: true,
          template: {
            description: product.description,
            ingredients: product.ingredients,
            image: 'placeholder',
            package: [product.sku.net_quantity, product.sku.net_unit],
            characteristics: Object.entries(product.characteristics).map(([label, value]) => ({
              label,
              value,
            })),
          },
        }
      })
  const inventoryProducts = () =>
    products.map((product) => ({
      id: product.id,
      name: product.name,
      slug: product.slug,
      status: product.status,
      image_url: product.images.find((image) => image.is_primary)?.url ?? null,
      initial_available:
        productFixtures.find((fixture) => fixture.id === product.id)?.available ?? false,
      sku: { ...product.sku },
    }))
  const productCount = (kind: 'category' | 'brand', id: number, includeArchived = false) =>
    products.filter(
      (product) =>
        (includeArchived || product.status !== 'ARCHIVED') &&
        (kind === 'category' ? product.category_id === id : product.brand_id === id),
    ).length
  return { handle, publicProducts, inventoryProducts, productCount }
}
