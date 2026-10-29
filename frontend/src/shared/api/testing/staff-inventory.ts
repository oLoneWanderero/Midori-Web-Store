type InventoryProduct = {
  id: number
  name: string
  slug: string
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'
  image_url: string | null
  initial_available: boolean
  sku: { id: number; sku: string; is_active: boolean }
}

type InventoryRecord = { sku_id: number; on_hand: number; reserved: number; updated_at: string }
type MovementType = 'RECEIPT' | 'SALE' | 'WRITE_OFF' | 'ADJUSTMENT'
type Movement = {
  id: number
  sku_id: number
  type: MovementType
  quantity: number
  employee_name: string
  order_id: number | null
  reason: string
  created_at: string
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function createStaffInventoryFixture(getProducts: () => InventoryProduct[]) {
  const inventory = new Map<number, InventoryRecord>()
  const movements = new Map<number, Movement[]>()
  let nextMovementId = 50_000

  const ensureRecords = () => {
    for (const product of getProducts()) {
      if (inventory.has(product.sku.id)) continue
      const seededAvailable = product.initial_available
      const onHand = seededAvailable ? 8 + (product.id % 13) : 0
      const reserved = seededAvailable && product.id % 4 === 0 ? Math.min(2, onHand) : 0
      const updatedAt = new Date(Date.UTC(2026, 8, 20 + (product.id % 9), 6, 0)).toISOString()
      inventory.set(product.sku.id, {
        sku_id: product.sku.id,
        on_hand: onHand,
        reserved,
        updated_at: updatedAt,
      })
      if (onHand > 0)
        movements.set(product.sku.id, [
          {
            id: nextMovementId++,
            sku_id: product.sku.id,
            type: 'RECEIPT',
            quantity: onHand,
            employee_name: 'Ирина Морозова',
            order_id: null,
            reason: `Начальный остаток ${product.sku.sku}`,
            created_at: updatedAt,
          },
        ])
    }
  }

  const productBySku = (skuId: number) => getProducts().find((product) => product.sku.id === skuId)
  const error = (code: string, message: string, status: number, details?: unknown) =>
    Response.json(
      { error: { code, message, ...(details === undefined ? {} : { details }) } },
      { status },
    )
  const item = (skuId: number) => {
    ensureRecords()
    const product = productBySku(skuId)
    const stock = inventory.get(skuId)
    if (!product || !stock) return undefined
    return {
      sku_id: skuId,
      product_id: product.id,
      product_name: product.name,
      product_slug: product.slug,
      image_url: product.image_url,
      article: product.sku.sku,
      is_active: product.sku.is_active && product.status !== 'ARCHIVED',
      on_hand: stock.on_hand,
      reserved: stock.reserved,
      available: stock.on_hand - stock.reserved,
      updated_at: stock.updated_at,
    }
  }
  const available = (skuId: number) => (item(skuId)?.available ?? 0) > 0
  const quantityLimit = (skuId: number) => Math.min(99, Math.max(0, item(skuId)?.available ?? 0))
  const parseBody = (init?: RequestInit) => {
    if (typeof init?.body !== 'string') return undefined
    try {
      const value = JSON.parse(init.body) as unknown
      return record(value) ? value : undefined
    } catch {
      return undefined
    }
  }
  const appendMovement = (
    skuId: number,
    type: MovementType,
    quantity: number,
    employeeName: string,
    reason: string,
  ) => {
    const createdAt = new Date().toISOString()
    const movement: Movement = {
      id: nextMovementId++,
      sku_id: skuId,
      type,
      quantity,
      employee_name: employeeName,
      order_id: null,
      reason,
      created_at: createdAt,
    }
    movements.set(skuId, [movement, ...(movements.get(skuId) ?? [])])
    return createdAt
  }

  const handle = async (
    url: URL,
    init: RequestInit | undefined,
    role: string | undefined,
    employeeName: string | undefined,
    csrfValid: boolean,
    scenario: string,
  ): Promise<Response | undefined> => {
    const root = /\/staff\/inventory$/.test(url.pathname)
    const movementMatch = url.pathname.match(/\/staff\/inventory\/(\d+)\/movements$/)
    const commandMatch = url.pathname.match(
      /\/staff\/inventory\/(\d+)\/(receive|write-off|adjust)$/,
    )
    const detailMatch =
      movementMatch || commandMatch ? null : url.pathname.match(/\/staff\/inventory\/(\d+)$/)
    if (!root && !movementMatch && !commandMatch && !detailMatch) return undefined
    if (role !== 'STAFF' && role !== 'ADMIN')
      return error(role ? 'FORBIDDEN' : 'AUTH_REQUIRED', 'Недостаточно прав.', role ? 403 : 401)
    const method = init?.method ?? 'GET'
    if (method !== 'GET' && !csrfValid)
      return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
    if (scenario === 'error') return error('UNAVAILABLE', 'Склад временно недоступен.', 503)
    ensureRecords()

    if (root) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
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
        return error('VALIDATION_ERROR', 'Некорректные параметры списка.', 422)
      const source =
        scenario === 'empty'
          ? []
          : getProducts()
              .map((product) => item(product.sku.id)!)
              .filter(
                (entry) =>
                  !q ||
                  `${entry.product_name} ${entry.article}`.toLocaleLowerCase('ru-RU').includes(q),
              )
      return Response.json({
        items: source.slice((page - 1) * pageSize, page * pageSize),
        total: source.length,
        page,
        page_size: pageSize,
      })
    }

    const skuId = Number((movementMatch || commandMatch || detailMatch)?.[1])
    const current = item(skuId)
    if (!current) return error('INVENTORY_NOT_FOUND', 'Складская позиция не найдена.', 404)
    if (detailMatch) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      return Response.json(current)
    }
    if (movementMatch) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('page_size') ?? '10')
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 100
      )
        return error('VALIDATION_ERROR', 'Некорректные параметры журнала.', 422)
      const source = scenario === 'empty' ? [] : (movements.get(skuId) ?? [])
      return Response.json({
        items: source.slice((page - 1) * pageSize, page * pageSize),
        total: source.length,
        page,
        page_size: pageSize,
      })
    }
    if (!commandMatch || method !== 'POST')
      return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
    if (!current.is_active) return error('SKU_INACTIVE', 'Складская позиция неактивна.', 409)
    const body = parseBody(init)
    const stock = inventory.get(skuId)!
    const action = commandMatch[2]
    const actor = employeeName?.trim() || 'Сотрудник магазина'
    if (action === 'receive') {
      const quantity = body?.quantity
      const comment = typeof body?.comment === 'string' ? body.comment.trim() : ''
      if (!positiveInteger(quantity) || comment.length < 3 || comment.length > 500)
        return error('VALIDATION_ERROR', 'Проверьте данные поступления.', 422)
      stock.on_hand += quantity
      stock.updated_at = appendMovement(skuId, 'RECEIPT', quantity, actor, comment)
      return Response.json(item(skuId))
    }
    if (action === 'write-off') {
      const quantity = body?.quantity
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
      if (!positiveInteger(quantity) || reason.length < 3 || reason.length > 500)
        return error('VALIDATION_ERROR', 'Проверьте данные списания.', 422)
      const availableNow = stock.on_hand - stock.reserved
      if (quantity > availableNow)
        return error('INSUFFICIENT_AVAILABLE_STOCK', 'Недостаточно доступного остатка.', 409, {
          available: availableNow,
          reserved: stock.reserved,
        })
      stock.on_hand -= quantity
      stock.updated_at = appendMovement(skuId, 'WRITE_OFF', -quantity, actor, reason)
      return Response.json(item(skuId))
    }
    const actualOnHand = body?.actual_on_hand
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (!nonNegativeInteger(actualOnHand) || reason.length < 3 || reason.length > 500)
      return error('VALIDATION_ERROR', 'Проверьте данные корректировки.', 422)
    if (actualOnHand < stock.reserved)
      return error('ADJUSTMENT_BELOW_RESERVED', 'Фактический остаток меньше резерва.', 409, {
        reserved: stock.reserved,
      })
    const delta = actualOnHand - stock.on_hand
    if (delta === 0) return error('NO_STOCK_CHANGE', 'Остаток не изменился.', 409)
    stock.on_hand = actualOnHand
    stock.updated_at = appendMovement(skuId, 'ADJUSTMENT', delta, actor, reason)
    return Response.json(item(skuId))
  }

  const deletionIssue = (skuId: number) => {
    const stock = item(skuId)
    if (stock && (stock.on_hand || stock.reserved)) return 'PRODUCT_STOCK_CONFLICT'
    if (movements.get(skuId)?.length) return 'PRODUCT_HISTORY_CONFLICT'
    return undefined
  }
  return { handle, available, quantityLimit, deletionIssue }
}
