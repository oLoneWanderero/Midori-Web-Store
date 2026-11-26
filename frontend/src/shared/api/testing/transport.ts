import type { Transport } from '../client'
import {
  filterFixture,
  fixtureProductDetail,
  fixtureProductPage,
  fixturePriceRange,
  productFixtures,
} from './products'
import { createStaffProductFixture } from './staff-products'
import { createStaffInventoryFixture } from './staff-inventory'
import { createCatalogManagementFixture } from './catalog-management'
import { createAdminUsersFixture } from './admin-users'
import { createReviewFixture, isReviewEndpoint } from './reviews'

export type CatalogScenario = 'success' | 'empty' | 'error' | 'slow'
type FixtureCartStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type FixturePublicOrder = {
  public_id: string
  status: 'NEW' | 'ASSEMBLING' | 'READY' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED'
  created_at: string
  reserved_until: string | null
  items: { name: string; quantity: number; unit_price: string; line_total: string }[]
  total_quantity: number
  total: string
  currency: 'RUB'
}
type FixtureCreatedOrder = { canonicalBody: string; publicId: string }
type FixtureRole = 'CUSTOMER' | 'STAFF' | 'ADMIN'
type FixtureProfile = { id: number; name: string; email: string; role: FixtureRole }
type FixtureOrderStatus = FixturePublicOrder['status']
type FixtureStaffOrder = Omit<FixturePublicOrder, 'items'> & {
  id: number
  customer_name: string
  phone: string
  email: string | null
  comment: string | null
  payment_method: 'PAY_ON_PICKUP'
  fulfillment_method: 'PICKUP'
  items: (FixturePublicOrder['items'][number] & { sku_id: number; article: string })[]
  history: {
    id: number
    status: FixtureOrderStatus
    created_at: string
    actor_type: 'CUSTOMER' | 'STAFF' | 'SYSTEM'
    actor_name: string | null
  }[]
}
type FixtureAccountOrder = FixturePublicOrder & {
  id: number
  customer_name: string
  phone: string
  email: string | null
  comment: string | null
  payment_method: 'PAY_ON_PICKUP'
  fulfillment_method: 'PICKUP'
}

const fixtureQuantityLimit = (productId: number) => 3 + (productId % 3)
const fixtureGuestCartStorageKey = 'midori:fixture-cart:v1'
const fixtureAccountCartStorageKey = 'midori:fixture-account-cart:v1'
const fixtureOrdersStorageKey = 'midori:fixture-orders:v1'
const fixtureAccountOrdersStorageKey = 'midori:fixture-account-orders:v1'
const fixtureProfileStorageKey = 'midori:fixture-profile:v1'
const csrfCookieName = 'csrf_token'
const fixtureSessionCookieName = 'fixture_session'
const defaultFixtureProfile: FixtureProfile = {
  id: 1,
  name: 'Анна Соколова',
  email: 'customer@example.com',
  role: 'CUSTOMER',
} as const
const fixtureProfiles = {
  staff: { id: 2, name: 'Ирина Морозова', email: 'staff@example.com', role: 'STAFF' },
  admin: { id: 3, name: 'Мария Волкова', email: 'admin@example.com', role: 'ADMIN' },
} as const satisfies Record<'staff' | 'admin', FixtureProfile>

const staffOrderStatuses = [
  'NEW',
  'ASSEMBLING',
  'READY',
  'NEW',
  'READY',
  'COMPLETED',
  'ASSEMBLING',
  'CANCELLED',
  'NEW',
  'EXPIRED',
  'READY',
  'COMPLETED',
  'NEW',
] as const
const dayInMilliseconds = 24 * 60 * 60 * 1000

function createSeededStaffOrders(referenceTime: number): FixtureStaffOrder[] {
  return staffOrderStatuses.map((status, index) => {
    const id = 220 - index
    const createdAt = new Date(referenceTime - (index + 1) * dayInMilliseconds)
    const activeReservation = status === 'NEW' || status === 'ASSEMBLING' || status === 'READY'
    const reservedUntil = new Date(referenceTime + ((index % 5) + 1) * dayInMilliseconds)
    const quantity = (index % 4) + 1
    const unitPrice = 450 + index * 125
    const transitionStatuses: FixtureOrderStatus[] =
      status === 'NEW'
        ? ['NEW']
        : status === 'ASSEMBLING'
          ? ['NEW', 'ASSEMBLING']
          : status === 'READY'
            ? ['NEW', 'ASSEMBLING', 'READY']
            : status === 'COMPLETED'
              ? ['NEW', 'ASSEMBLING', 'READY', 'COMPLETED']
              : ['NEW', status]
    const customerName =
      index % 3 === 0 ? 'Анна Соколова' : index % 3 === 1 ? 'Елена Ким' : 'Максим Орлов'
    return {
      id,
      public_id: `50000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      status,
      created_at: createdAt.toISOString(),
      reserved_until: activeReservation ? reservedUntil.toISOString() : null,
      items: [
        {
          sku_id: 1000 + id,
          article: `MID-${id}`,
          name: index % 2 === 0 ? 'Витамин C Aki' : 'Гель для умывания Mori',
          quantity,
          unit_price: `${unitPrice}.00`,
          line_total: `${unitPrice * quantity}.00`,
        },
      ],
      total_quantity: quantity,
      total: `${unitPrice * quantity}.00`,
      currency: 'RUB',
      customer_name: customerName,
      phone: index % 2 === 0 ? '+7 (914) 123-45-67' : '+7 (999) 555-20-20',
      email: index % 4 === 0 ? null : `customer${id}@example.com`,
      comment: index % 3 === 0 ? 'Позвоните перед выдачей' : null,
      payment_method: 'PAY_ON_PICKUP',
      fulfillment_method: 'PICKUP',
      history: transitionStatuses.map((historyStatus, historyIndex) => ({
        id: id * 10 + historyIndex,
        status: historyStatus,
        created_at: new Date(createdAt.getTime() + historyIndex * 60 * 60 * 1000).toISOString(),
        actor_type:
          historyIndex === 0 ? 'CUSTOMER' : historyStatus === 'EXPIRED' ? 'SYSTEM' : 'STAFF',
        actor_name:
          historyIndex === 0 ? customerName : historyStatus === 'EXPIRED' ? null : 'Ирина Морозова',
      })),
    }
  })
}

function createSeededAccountOrders(referenceTime: number): FixtureAccountOrder[] {
  return [
    {
      id: 102,
      public_id: '40000000-0000-4000-8000-000000000002',
      status: 'READY',
      created_at: new Date(referenceTime - dayInMilliseconds).toISOString(),
      reserved_until: new Date(referenceTime + dayInMilliseconds).toISOString(),
      items: [{ name: 'Витамин C Aki', quantity: 1, unit_price: '1305.00', line_total: '1305.00' }],
      total_quantity: 1,
      total: '1305.00',
      currency: 'RUB',
      customer_name: 'Анна Соколова',
      phone: '+7 (914) 123-45-67',
      email: 'customer@example.com',
      comment: 'Позвоните перед выдачей',
      payment_method: 'PAY_ON_PICKUP',
      fulfillment_method: 'PICKUP',
    },
    {
      id: 101,
      public_id: '40000000-0000-4000-8000-000000000001',
      status: 'COMPLETED',
      created_at: new Date(referenceTime - 14 * dayInMilliseconds).toISOString(),
      reserved_until: null,
      items: [
        { name: 'Гель для умывания Mori', quantity: 2, unit_price: '255.00', line_total: '510.00' },
      ],
      total_quantity: 2,
      total: '510.00',
      currency: 'RUB',
      customer_name: 'Анна Соколова',
      phone: '+7 (914) 123-45-67',
      email: 'customer@example.com',
      comment: null,
      payment_method: 'PAY_ON_PICKUP',
      fulfillment_method: 'PICKUP',
    },
  ]
}

function readCookie(name: string) {
  if (typeof document === 'undefined') return undefined
  const prefix = `${encodeURIComponent(name)}=`
  const match = document.cookie.split('; ').find((item) => item.startsWith(prefix))
  return match ? decodeURIComponent(match.slice(prefix.length)) : undefined
}

function writeCookie(name: string, value: string) {
  if (typeof document === 'undefined') return
  document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; Path=/; SameSite=Lax`
}

function clearCookie(name: string) {
  if (typeof document === 'undefined') return
  document.cookie = `${encodeURIComponent(name)}=; Max-Age=0; Path=/; SameSite=Lax`
}

function currentCsrfToken() {
  return readCookie(csrfCookieName) ?? 'fixture-csrf-token'
}

function ensureCsrfCookie() {
  if (!readCookie(csrfCookieName)) writeCookie(csrfCookieName, 'fixture-csrf-token')
}

function rotateCsrfCookie() {
  writeCookie(csrfCookieName, `${currentCsrfToken()}-rotated`)
}

function multiplyMoney(value: string, quantity: number) {
  const [rubles, kopecks] = value.split('.')
  const totalKopecks = (Number(rubles) * 100 + Number(kopecks)) * quantity
  return `${Math.floor(totalKopecks / 100)}.${String(totalKopecks % 100).padStart(2, '0')}`
}

function error(code: string, message: string, status: number, details?: unknown) {
  return Response.json(
    { error: { code, message, ...(details === undefined ? {} : { details }) } },
    { status },
  )
}

function requestBody(init?: RequestInit): Record<string, unknown> | undefined {
  if (typeof init?.body !== 'string') return undefined
  try {
    const value = JSON.parse(init.body) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function storedCart(storage: FixtureCartStorage | undefined, storageKey: string) {
  const cart = new Map<number, number>()
  if (!storage) return cart
  try {
    const value = JSON.parse(storage.getItem(storageKey) ?? '[]') as unknown
    if (!Array.isArray(value)) return cart
    for (const entry of value) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [skuId, quantity] = entry
      const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
      if (
        product &&
        typeof quantity === 'number' &&
        Number.isSafeInteger(quantity) &&
        quantity >= 1 &&
        quantity <= fixtureQuantityLimit(product.id)
      )
        cart.set(skuId, quantity)
    }
  } catch {
    try {
      storage.removeItem(storageKey)
    } catch {
      /* Storage can be disabled by the browser. */
    }
  }
  return cart
}

function isFixturePublicOrder(value: unknown): value is FixturePublicOrder {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const order = value as Record<string, unknown>
  return (
    typeof order.public_id === 'string' &&
    typeof order.status === 'string' &&
    ['NEW', 'ASSEMBLING', 'READY', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(order.status) &&
    typeof order.created_at === 'string' &&
    (order.reserved_until === null || typeof order.reserved_until === 'string') &&
    Array.isArray(order.items) &&
    typeof order.total_quantity === 'number' &&
    typeof order.total === 'string' &&
    order.currency === 'RUB'
  )
}

function storedPublicOrders(storage: FixtureCartStorage | undefined) {
  const orders = new Map<string, FixturePublicOrder>()
  if (!storage) return orders
  try {
    const value = JSON.parse(storage.getItem(fixtureOrdersStorageKey) ?? '[]') as unknown
    if (!Array.isArray(value)) return orders
    let needsCleanup = false
    for (const entry of value) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        typeof entry[1] !== 'object' ||
        entry[1] === null ||
        Array.isArray(entry[1])
      )
        continue
      const stored = entry[1] as Record<string, unknown>
      const candidate = isFixturePublicOrder(stored) ? stored : stored.order
      if (!isFixturePublicOrder(candidate)) continue
      orders.set(candidate.public_id, candidate)
      if (entry[0] !== candidate.public_id || candidate !== stored) needsCleanup = true
    }
    if (needsCleanup) storage.setItem(fixtureOrdersStorageKey, JSON.stringify([...orders]))
  } catch {
    try {
      storage.removeItem(fixtureOrdersStorageKey)
    } catch {
      /* Storage can be disabled by the browser. */
    }
  }
  return orders
}

function storedProfile(storage: FixtureCartStorage | undefined): FixtureProfile {
  if (!storage) return { ...defaultFixtureProfile }
  try {
    const value = JSON.parse(storage.getItem(fixtureProfileStorageKey) ?? 'null') as unknown
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const profile = value as Record<string, unknown>
      if (
        profile.id === 1 &&
        typeof profile.name === 'string' &&
        profile.name.trim().length >= 2 &&
        typeof profile.email === 'string' &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email) &&
        profile.role === 'CUSTOMER'
      )
        return profile as FixtureProfile
    }
  } catch {
    /* The default profile remains available. */
  }
  return { ...defaultFixtureProfile }
}

function isFixtureAccountOrder(value: unknown): value is FixtureAccountOrder {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const order = value as Record<string, unknown>
  return (
    typeof order.id === 'number' &&
    Number.isSafeInteger(order.id) &&
    order.id > 0 &&
    typeof order.public_id === 'string' &&
    typeof order.status === 'string' &&
    ['NEW', 'ASSEMBLING', 'READY', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(order.status) &&
    typeof order.created_at === 'string' &&
    (order.reserved_until === null || typeof order.reserved_until === 'string') &&
    Array.isArray(order.items) &&
    typeof order.total_quantity === 'number' &&
    typeof order.total === 'string' &&
    order.currency === 'RUB' &&
    typeof order.customer_name === 'string' &&
    typeof order.phone === 'string' &&
    (order.email === null || typeof order.email === 'string') &&
    (order.comment === null || typeof order.comment === 'string') &&
    order.payment_method === 'PAY_ON_PICKUP' &&
    order.fulfillment_method === 'PICKUP'
  )
}

function storedAccountOrders(storage: FixtureCartStorage | undefined, referenceTime: number) {
  if (storage) {
    try {
      const value = JSON.parse(storage.getItem(fixtureAccountOrdersStorageKey) ?? 'null') as unknown
      if (Array.isArray(value) && value.every(isFixtureAccountOrder)) return value
    } catch {
      /* Seeded orders remain available. */
    }
  }
  return createSeededAccountOrders(referenceTime).map((order) => ({
    ...order,
    items: order.items.map((item) => ({ ...item })),
  }))
}

export function createFixtureTransport(
  scenario: CatalogScenario = 'success',
  storage?: FixtureCartStorage,
): Transport {
  const referenceTime = Date.now()
  const productCounter: {
    current?: (kind: 'category' | 'brand', id: number, includeArchived?: boolean) => number
  } = {}
  const deletionGuard: { current?: (skuId: number) => string | undefined } = {}
  const catalogManagementFixture = createCatalogManagementFixture(
    (kind, id, includeArchived) => productCounter.current?.(kind, id, includeArchived) ?? 0,
  )
  const staffProductFixture = createStaffProductFixture(catalogManagementFixture, (skuId) =>
    deletionGuard.current?.(skuId),
  )
  productCounter.current = staffProductFixture.productCount
  const staffInventoryFixture = createStaffInventoryFixture(staffProductFixture.inventoryProducts)
  deletionGuard.current = staffInventoryFixture.deletionIssue
  const adminUsersFixture = createAdminUsersFixture()
  const reviewFixture = createReviewFixture({
    storage,
    empty: scenario === 'empty',
    product: (id) => {
      const stored = staffProductFixture.inventoryProducts().find((item) => item.id === id)
      if (!stored) return undefined
      const published = staffProductFixture.publicProducts().find((item) => item.id === id)
      const categories = catalogManagementFixture.categories()
      let category = categories.find((item) => item.slug === published?.category)
      let categoryVisible = !!category
      const visited = new Set<number>()
      while (category) {
        if (!category.is_active || visited.has(category.id)) {
          categoryVisible = false
          break
        }
        visited.add(category.id)
        if (category.parent_id === null) break
        const parentId = category.parent_id
        category = categories.find((item) => item.id === parentId)
        if (!category) categoryVisible = false
      }
      const visible =
        !!published &&
        stored.sku.is_active &&
        categoryVisible &&
        catalogManagementFixture
          .brands()
          .some((brand) => brand.slug === published.brand_slug && brand.is_active)
      return { id: stored.id, name: stored.name, slug: stored.slug, visible }
    },
  })
  const guestCart = storedCart(storage, fixtureGuestCartStorageKey)
  const accountCart = storedCart(storage, fixtureAccountCartStorageKey)
  const createdOrders = new Map<string, FixtureCreatedOrder>()
  const publicOrders = storedPublicOrders(storage)
  let currentProfile = storedProfile(storage)
  const roleProfiles: Record<'staff' | 'admin', FixtureProfile> = {
    staff: { ...fixtureProfiles.staff },
    admin: { ...fixtureProfiles.admin },
  }
  const accountOrderRecords = storedAccountOrders(storage, referenceTime)
  const staffOrderRecords = createSeededStaffOrders(referenceTime).map((order) => ({
    ...order,
    items: order.items.map((item) => ({ ...item })),
    history: order.history.map((entry) => ({ ...entry })),
  }))
  const sessionProfile = () => {
    const session = readCookie(fixtureSessionCookieName)
    const profile =
      session === 'customer'
        ? currentProfile
        : session === 'staff' || session === 'admin'
          ? roleProfiles[session]
          : undefined
    if (!profile || adminUsersFixture.isBlocked(profile.id)) return undefined
    return { ...profile, role: adminUsersFixture.roleOf(profile.id) ?? profile.role }
  }
  const persistCart = (cart: Map<number, number>, storageKey: string) => {
    if (!storage) return
    try {
      if (cart.size === 0) storage.removeItem(storageKey)
      else storage.setItem(storageKey, JSON.stringify([...cart]))
    } catch {
      /* The fixture remains usable in memory when storage is unavailable. */
    }
  }
  const activeCart = () =>
    readCookie(fixtureSessionCookieName) === 'customer' ? accountCart : guestCart
  const cartValue = (cart: Map<number, number>) => {
    const items = [...cart].map(([skuId, quantity]) => {
      const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)!
      return {
        sku_id: skuId,
        product_slug: product.slug,
        name: product.name,
        image_url: product.image_url,
        quantity,
        unit_price: product.price,
        line_total: multiplyMoney(product.price, quantity),
        available: product.active && product.available,
      }
    })
    const totalKopecks = items.reduce((sum, item) => {
      const [rubles, kopecks] = item.line_total.split('.')
      return sum + Number(rubles) * 100 + Number(kopecks)
    }, 0)
    return {
      items,
      total_quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      total: `${Math.floor(totalKopecks / 100)}.${String(totalKopecks % 100).padStart(2, '0')}`,
      currency: 'RUB' as const,
    }
  }
  const cartResponse = (cart = activeCart()) => Response.json(cartValue(cart))
  const persistOrders = () => {
    if (!storage) return
    try {
      if (publicOrders.size === 0) storage.removeItem(fixtureOrdersStorageKey)
      else storage.setItem(fixtureOrdersStorageKey, JSON.stringify([...publicOrders]))
    } catch {
      /* The fixture remains usable in memory when storage is unavailable. */
    }
  }
  const persistProfile = () => {
    if (!storage) return
    try {
      storage.setItem(fixtureProfileStorageKey, JSON.stringify(currentProfile))
    } catch {
      /* The fixture remains usable in memory. */
    }
  }
  const persistAccountOrders = () => {
    if (!storage) return
    try {
      storage.setItem(fixtureAccountOrdersStorageKey, JSON.stringify(accountOrderRecords))
    } catch {
      /* The fixture remains usable in memory. */
    }
  }
  const publicOrderValue = (
    publicId: string,
    requestedItems: Map<number, number>,
  ): FixturePublicOrder => {
    const items = [...requestedItems].map(([skuId, quantity]) => {
      const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)!
      return {
        name: product.name,
        quantity,
        unit_price: product.price,
        line_total: multiplyMoney(product.price, quantity),
      }
    })
    const totalKopecks = items.reduce((sum, item) => {
      const [rubles, kopecks] = item.line_total.split('.')
      return sum + Number(rubles) * 100 + Number(kopecks)
    }, 0)
    const createdAt = new Date()
    return {
      public_id: publicId,
      status: 'NEW',
      created_at: createdAt.toISOString(),
      reserved_until: new Date(createdAt.getTime() + 24 * 60 * 60 * 1000).toISOString(),
      items,
      total_quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      total: `${Math.floor(totalKopecks / 100)}.${String(totalKopecks % 100).padStart(2, '0')}`,
      currency: 'RUB',
    }
  }
  const mergeGuestCart = () => {
    const summary = {
      guest_item_count: guestCart.size,
      merged_item_count: 0,
      adjusted_item_count: 0,
      removed_item_count: 0,
    }
    for (const [skuId, guestQuantity] of guestCart) {
      const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
      if (!product || !product.active || !product.available) {
        summary.removed_item_count += 1
        continue
      }
      const currentQuantity = accountCart.get(skuId) ?? 0
      const requestedQuantity = currentQuantity + guestQuantity
      const acceptedQuantity = Math.min(requestedQuantity, fixtureQuantityLimit(product.id))
      accountCart.set(skuId, acceptedQuantity)
      if (acceptedQuantity === requestedQuantity) summary.merged_item_count += 1
      else summary.adjusted_item_count += 1
    }
    guestCart.clear()
    persistCart(guestCart, fixtureGuestCartStorageKey)
    persistCart(accountCart, fixtureAccountCartStorageKey)
    return summary
  }

  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const method = init?.method ?? 'GET'
    const categories = url.pathname.endsWith('/categories')
    const filters = url.pathname.endsWith('/products/filters')
    const products = url.pathname.endsWith('/products')
    const detailMatch = filters
      ? null
      : url.pathname.match(/\/products\/([a-z0-9]+(?:-[a-z0-9]+)*)$/)
    const csrf = url.pathname.endsWith('/auth/csrf')
    const authMe = url.pathname.endsWith('/auth/me')
    const authLogin = url.pathname.endsWith('/auth/login')
    const authRegister = url.pathname.endsWith('/auth/register')
    const authLogout = url.pathname.endsWith('/auth/logout')
    const authLogoutAll = url.pathname.endsWith('/auth/logout-all')
    const profile = !authMe && url.pathname.endsWith('/me')
    const accountOrdersRoot = url.pathname.endsWith('/me/orders')
    const accountOrderCancelMatch = url.pathname.match(/\/me\/orders\/(\d+)\/cancel$/)
    const accountOrderMatch = url.pathname.match(/\/me\/orders\/(\d+)$/)
    const staffOrdersRoot = url.pathname.endsWith('/staff/orders')
    const staffOrderMatch = url.pathname.match(/\/staff\/orders\/(\d+)$/)
    const staffOrderCommandMatch = url.pathname.match(
      /\/staff\/orders\/(\d+)\/(start-assembling|mark-ready|complete|cancel)$/,
    )
    const checkoutPreview = url.pathname.endsWith('/checkout/preview')
    const orders = !staffOrdersRoot && url.pathname.endsWith('/orders')
    const publicOrderMatch = url.pathname.match(/\/orders\/public\/([^/]+)$/)
    const cartRoot = url.pathname.endsWith('/cart')
    const cartItems = url.pathname.endsWith('/cart/items')
    const cartItemMatch = url.pathname.match(/\/cart\/items\/(\d+)$/)
    const staffProductEndpoint =
      url.pathname.includes('/staff/products') || url.pathname.endsWith('/staff/catalog/options')
    const staffInventoryEndpoint = url.pathname.includes('/staff/inventory')
    const referenceManagementEndpoint =
      url.pathname.includes('/staff/brands') || url.pathname.includes('/admin/categories')
    const adminUsersEndpoint = url.pathname.includes('/admin/users')
    const reviewEndpoint = isReviewEndpoint(url.pathname)
    if (
      !categories &&
      !filters &&
      !products &&
      !detailMatch &&
      !csrf &&
      !authMe &&
      !authLogin &&
      !authRegister &&
      !authLogout &&
      !authLogoutAll &&
      !profile &&
      !accountOrdersRoot &&
      !accountOrderCancelMatch &&
      !accountOrderMatch &&
      !staffOrdersRoot &&
      !staffOrderMatch &&
      !staffOrderCommandMatch &&
      !staffProductEndpoint &&
      !staffInventoryEndpoint &&
      !referenceManagementEndpoint &&
      !adminUsersEndpoint &&
      !reviewEndpoint &&
      !checkoutPreview &&
      !orders &&
      !publicOrderMatch &&
      !cartRoot &&
      !cartItems &&
      !cartItemMatch
    ) {
      return Response.json(
        { error: { code: 'NOT_IMPLEMENTED', message: 'Тестовый ответ не задан.' } },
        { status: 501 },
      )
    }
    const signal = init?.signal
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        reject(new DOMException('Aborted', 'AbortError'))
      }
      const timer = setTimeout(
        () => {
          signal?.removeEventListener('abort', abort)
          resolve()
        },
        scenario === 'slow' ? 3000 : 250,
      )
      signal?.addEventListener('abort', abort, { once: true })
    })
    if (csrf) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      ensureCsrfCookie()
      return new Response(null, { status: 204 })
    }
    if (reviewEndpoint) {
      const response = reviewFixture.handle(
        url,
        init,
        sessionProfile(),
        new Headers(init?.headers).get('X-CSRF-Token') === currentCsrfToken(),
        scenario === 'error',
      )
      if (
        method !== 'GET' ||
        !url.pathname.endsWith('/reviews') ||
        url.pathname.includes('/admin/')
      ) {
        response.headers.set('Cache-Control', 'no-store')
        response.headers.set('Vary', 'Cookie')
      }
      return response
    }
    if (staffProductEndpoint) {
      const staffProductResponse = await staffProductFixture.handle(
        url,
        init,
        sessionProfile()?.role,
        new Headers(init?.headers).get('X-CSRF-Token') === currentCsrfToken(),
        scenario,
      )
      if (staffProductResponse) return staffProductResponse
    }
    if (staffInventoryEndpoint) {
      const profile = sessionProfile()
      const inventoryResponse = await staffInventoryFixture.handle(
        url,
        init,
        profile?.role,
        profile?.name,
        new Headers(init?.headers).get('X-CSRF-Token') === currentCsrfToken(),
        scenario,
      )
      if (inventoryResponse) return inventoryResponse
    }
    if (referenceManagementEndpoint) {
      const current = sessionProfile()
      const response = await catalogManagementFixture.handle(
        url,
        init,
        current?.role,
        new Headers(init?.headers).get('X-CSRF-Token') === currentCsrfToken(),
        scenario,
      )
      if (response) return response
    }
    if (adminUsersEndpoint) {
      const current = sessionProfile()
      const response = await adminUsersFixture.handle(
        url,
        init,
        current?.role,
        current?.id,
        new Headers(init?.headers).get('X-CSRF-Token') === currentCsrfToken(),
        scenario,
      )
      if (response) return response
    }
    if (publicOrderMatch) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (scenario === 'error') return error('UNAVAILABLE', 'Заказ временно недоступен.', 503)
      const order = publicOrders.get(publicOrderMatch[1]!)
      return order ? Response.json(order) : error('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
    }
    if (profile) {
      const session = readCookie(fixtureSessionCookieName)
      if (!sessionProfile()) return error('AUTH_REQUIRED', 'Требуется вход.', 401)
      if (method !== 'PATCH') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (scenario === 'error') return error('UNAVAILABLE', 'Профиль временно недоступен.', 503)
      const body = requestBody(init)
      const name = typeof body?.name === 'string' ? body.name.trim() : ''
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
      const fields: Record<string, string> = {}
      if (name.length < 2) fields.name = 'TOO_SHORT'
      else if (name.length > 100) fields.name = 'TOO_LONG'
      if (!email) fields.email = 'REQUIRED'
      else if (email.length > 254) fields.email = 'TOO_LONG'
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields.email = 'INVALID'
      else if (email === 'used@example.com') fields.email = 'ALREADY_REGISTERED'
      if (Object.keys(fields).length > 0)
        return error('VALIDATION_ERROR', 'Проверьте контактные данные.', 422, { fields })
      if (session === 'customer') {
        currentProfile = { ...currentProfile, name, email }
        adminUsersFixture.updateIdentity(currentProfile.id, name, email)
        reviewFixture.renameAuthor(currentProfile.id, name)
        persistProfile()
        return Response.json(currentProfile)
      }
      if (session === 'staff' || session === 'admin') {
        roleProfiles[session] = { ...roleProfiles[session], name, email }
        adminUsersFixture.updateIdentity(roleProfiles[session].id, name, email)
        reviewFixture.renameAuthor(roleProfiles[session].id, name)
        return Response.json(roleProfiles[session])
      }
      return error('AUTH_REQUIRED', 'Требуется вход.', 401)
    }
    if (accountOrderCancelMatch) {
      if (readCookie(fixtureSessionCookieName) !== 'customer')
        return error('AUTH_REQUIRED', 'Требуется вход.', 401)
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Отмена заказа временно недоступна.', 503)
      const index = accountOrderRecords.findIndex(
        (item) => item.id === Number(accountOrderCancelMatch[1]),
      )
      const order = accountOrderRecords[index]
      if (!order) return error('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
      if (!['NEW', 'ASSEMBLING', 'READY'].includes(order.status)) {
        return error('ORDER_STATE_CONFLICT', 'Заказ уже нельзя отменить.', 409, {
          current_status: order.status,
        })
      }
      const cancelled: FixtureAccountOrder = { ...order, status: 'CANCELLED', reserved_until: null }
      accountOrderRecords[index] = cancelled
      const publicOrder = publicOrders.get(order.public_id)
      if (publicOrder)
        publicOrders.set(order.public_id, {
          ...publicOrder,
          status: 'CANCELLED',
          reserved_until: null,
        })
      persistAccountOrders()
      persistOrders()
      return Response.json(cancelled)
    }
    if (accountOrdersRoot || accountOrderMatch) {
      if (readCookie(fixtureSessionCookieName) !== 'customer')
        return error('AUTH_REQUIRED', 'Требуется вход.', 401)
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'История заказов временно недоступна.', 503)
      if (accountOrderMatch) {
        const order = accountOrderRecords.find((item) => item.id === Number(accountOrderMatch[1]))
        return order ? Response.json(order) : error('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
      }
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('page_size') ?? '10')
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 100
      )
        return error('VALIDATION_ERROR', 'Некорректная страница.', 422)
      const sorted =
        scenario === 'empty'
          ? []
          : [...accountOrderRecords].sort((left, right) =>
              right.created_at.localeCompare(left.created_at),
            )
      const items = sorted
        .slice((page - 1) * pageSize, page * pageSize)
        .map(
          ({
            id,
            public_id,
            status,
            created_at,
            reserved_until,
            total_quantity,
            total,
            currency,
          }) => ({
            id,
            public_id,
            status,
            created_at,
            reserved_until,
            total_quantity,
            total,
            currency,
          }),
        )
      return Response.json({ items, total: sorted.length, page, page_size: pageSize })
    }
    if (staffOrdersRoot || staffOrderMatch || staffOrderCommandMatch) {
      const staff = sessionProfile()
      if (!staff) return error('AUTH_REQUIRED', 'Требуется вход.', 401)
      if (staff.role !== 'STAFF' && staff.role !== 'ADMIN')
        return error('FORBIDDEN', 'Недостаточно прав.', 403)
      if (staffOrderCommandMatch) {
        if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
        if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
          return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
        if (scenario === 'error')
          return error('UNAVAILABLE', 'Команда заказа временно недоступна.', 503)
        const index = staffOrderRecords.findIndex(
          (item) => item.id === Number(staffOrderCommandMatch[1]),
        )
        const order = staffOrderRecords[index]
        if (!order) return error('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
        const changedAt = () =>
          new Date(
            Math.max(Date.now(), Date.parse(order.history.at(-1)!.created_at) + 1),
          ).toISOString()
        if (
          order.reserved_until &&
          ['NEW', 'ASSEMBLING', 'READY'].includes(order.status) &&
          Date.parse(order.reserved_until) <= Date.now()
        ) {
          const expired: FixtureStaffOrder = {
            ...order,
            status: 'EXPIRED',
            reserved_until: null,
            history: [
              ...order.history,
              {
                id: Math.max(0, ...order.history.map((entry) => entry.id)) + 1,
                status: 'EXPIRED',
                created_at: changedAt(),
                actor_type: 'SYSTEM',
                actor_name: null,
              },
            ],
          }
          staffOrderRecords[index] = expired
          return error('ORDER_STATE_CONFLICT', 'Срок резерва истёк.', 409, {
            current_status: 'EXPIRED',
          })
        }
        const command = staffOrderCommandMatch[2]
        const targetStatus: FixtureOrderStatus =
          command === 'start-assembling'
            ? 'ASSEMBLING'
            : command === 'mark-ready'
              ? 'READY'
              : command === 'complete'
                ? 'COMPLETED'
                : 'CANCELLED'
        const allowed =
          command === 'cancel'
            ? ['NEW', 'ASSEMBLING', 'READY'].includes(order.status)
            : (command === 'start-assembling' && order.status === 'NEW') ||
              (command === 'mark-ready' && order.status === 'ASSEMBLING') ||
              (command === 'complete' && order.status === 'READY')
        if (!allowed)
          return error('ORDER_STATE_CONFLICT', 'Состояние заказа уже изменилось.', 409, {
            current_status: order.status,
          })
        const changedAtValue = changedAt()
        const next: FixtureStaffOrder = {
          ...order,
          status: targetStatus,
          reserved_until:
            command === 'mark-ready'
              ? new Date(Date.parse(changedAtValue) + 48 * 60 * 60 * 1000).toISOString()
              : command === 'complete' || command === 'cancel'
                ? null
                : order.reserved_until,
          history: [
            ...order.history,
            {
              id: Math.max(0, ...order.history.map((entry) => entry.id)) + 1,
              status: targetStatus,
              created_at: changedAtValue,
              actor_type: 'STAFF',
              actor_name: staff.name,
            },
          ],
        }
        staffOrderRecords[index] = next
        return Response.json(next)
      }
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Список заказов временно недоступен.', 503)
      if (staffOrderMatch) {
        const order =
          scenario === 'empty'
            ? undefined
            : staffOrderRecords.find((item) => item.id === Number(staffOrderMatch[1]))
        return order ? Response.json(order) : error('ORDER_NOT_FOUND', 'Заказ не найден.', 404)
      }
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('page_size') ?? '10')
      const status = url.searchParams.get('status')
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 100 ||
        (status !== null &&
          !['NEW', 'ASSEMBLING', 'READY', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(status))
      ) {
        return error('VALIDATION_ERROR', 'Некорректные параметры списка.', 422)
      }
      const filtered =
        scenario === 'empty'
          ? []
          : staffOrderRecords.filter((order) => status === null || order.status === status)
      const items = filtered
        .slice((page - 1) * pageSize, page * pageSize)
        .map(
          ({
            id,
            public_id,
            status: orderStatus,
            created_at,
            reserved_until,
            total_quantity,
            total,
            currency,
          }) => ({
            id,
            public_id,
            status: orderStatus,
            created_at,
            reserved_until,
            total_quantity,
            total,
            currency,
          }),
        )
      return Response.json({ items, total: filtered.length, page, page_size: pageSize })
    }
    if (authMe) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Сервис аккаунтов временно недоступен.', 503)
      const session = readCookie(fixtureSessionCookieName)
      const sessionId =
        session === 'customer'
          ? currentProfile.id
          : session === 'staff'
            ? roleProfiles.staff.id
            : session === 'admin'
              ? roleProfiles.admin.id
              : undefined
      if (sessionId && adminUsersFixture.isBlocked(sessionId))
        return error('ACCOUNT_BLOCKED', 'Учетная запись заблокирована.', 403)
      const current = sessionProfile()
      return current ? Response.json(current) : error('AUTH_REQUIRED', 'Требуется вход.', 401)
    }
    if (authLogout || authLogoutAll) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Сервис аккаунтов временно недоступен.', 503)
      clearCookie(fixtureSessionCookieName)
      rotateCsrfCookie()
      return new Response(null, { status: 204 })
    }
    if (/\/auth\/(email-verification|password-reset)\/(request|confirm)$/.test(url.pathname)) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      return error('MAIL_UNAVAILABLE', 'Для писем используется настоящий API и SMTP.', 503)
    }
    if (authLogin || authRegister) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Сервис аккаунтов временно недоступен.', 503)
      const body = requestBody(init)
      if (authRegister && body?.documents_accepted !== true)
        return error('VALIDATION_ERROR', 'Подтвердите ознакомление с документами.', 422, {
          fields: { documents_accepted: 'INVALID' },
        })
      const email = typeof body?.email === 'string' ? body.email : ''
      const password = typeof body?.password === 'string' ? body.password : ''
      if (!email.includes('@'))
        return error('VALIDATION_ERROR', 'Некорректная почта.', 422, {
          fields: { email: 'INVALID' },
        })
      if (!password)
        return error('VALIDATION_ERROR', 'Пароль обязателен.', 422, {
          fields: { password: 'REQUIRED' },
        })
      if (authLogin) {
        const sessionsByEmail = {
          'customer@example.com': 'customer',
          'staff@example.com': 'staff',
          'admin@example.com': 'admin',
        } as const
        const session = sessionsByEmail[email.toLowerCase() as keyof typeof sessionsByEmail]
        if (!session || password !== 'Midori123')
          return error('INVALID_CREDENTIALS', 'Учетные данные не совпали.', 401)
        const sessionId = session === 'customer' ? currentProfile.id : roleProfiles[session].id
        if (adminUsersFixture.isBlocked(sessionId))
          return error('ACCOUNT_BLOCKED', 'Учетная запись заблокирована.', 403)
        const cartMerge =
          session === 'customer'
            ? mergeGuestCart()
            : {
                guest_item_count: 0,
                merged_item_count: 0,
                adjusted_item_count: 0,
                removed_item_count: 0,
              }
        writeCookie(fixtureSessionCookieName, session)
        rotateCsrfCookie()
        return Response.json({
          cart: cartValue(session === 'customer' ? accountCart : guestCart),
          cart_merge: cartMerge,
        })
      }
      const name = typeof body?.name === 'string' ? body.name.trim() : ''
      if (name.length < 2)
        return error('VALIDATION_ERROR', 'Некорректное имя.', 422, {
          fields: { name: 'TOO_SHORT' },
        })
      if (password.length < 8)
        return error('VALIDATION_ERROR', 'Некорректный пароль.', 422, {
          fields: { password: 'TOO_SHORT' },
        })
      if (
        ['customer@example.com', 'staff@example.com', 'admin@example.com'].includes(
          email.toLowerCase(),
        )
      )
        return error('EMAIL_ALREADY_REGISTERED', 'Адрес уже используется.', 409, {
          fields: { email: 'ALREADY_REGISTERED' },
        })
      return Response.json({ registered: true }, { status: 201 })
    }
    if (checkoutPreview) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Проверка заказа временно недоступна.', 503)
      return cartResponse()
    }
    if (orders) {
      if (method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      if (new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (scenario === 'error')
        return error('UNAVAILABLE', 'Создание заказа временно недоступно.', 503)
      const body = requestBody(init)
      const requestId = body?.client_request_id
      const items = body?.items
      if (
        typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        typeof body?.customer_name !== 'string' ||
        typeof body?.phone !== 'string' ||
        body?.payment_method !== 'PAY_ON_PICKUP' ||
        !Array.isArray(items) ||
        items.length === 0
      ) {
        return error('VALIDATION_ERROR', 'Проверьте данные заказа.', 422)
      }
      const { client_request_id: ignoredRequestId, ...canonicalValue } = body
      void ignoredRequestId
      const canonicalBody = JSON.stringify(canonicalValue)
      const existing = createdOrders.get(requestId)
      if (existing) {
        if (existing.canonicalBody !== canonicalBody)
          return error('IDEMPOTENCY_CONFLICT', 'Ключ уже использован с другими данными.', 409)
        return Response.json({ public_id: existing.publicId })
      }
      const contactFields: Record<string, string> = {}
      if (body.customer_name.trim().length < 2 || body.customer_name.length > 100)
        contactFields.customer_name = 'INVALID'
      const phoneDigits = body.phone.replace(/\D/g, '')
      if (phoneDigits.length < 10 || phoneDigits.length > 15) contactFields.phone = 'INVALID'
      if (
        body.email !== null &&
        (typeof body.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))
      )
        contactFields.email = 'INVALID'
      if (body.comment !== null && (typeof body.comment !== 'string' || body.comment.length > 500))
        contactFields.comment = 'INVALID'
      if (Object.keys(contactFields).length > 0)
        return error('VALIDATION_ERROR', 'Проверьте контактные данные.', 422, {
          fields: contactFields,
        })

      const requestedItems = new Map<number, number>()
      for (const item of items) {
        if (typeof item !== 'object' || item === null || Array.isArray(item))
          return error('VALIDATION_ERROR', 'Проверьте состав заказа.', 422)
        const skuId = 'sku_id' in item ? item.sku_id : undefined
        const quantity = 'quantity' in item ? item.quantity : undefined
        if (
          typeof skuId !== 'number' ||
          !Number.isSafeInteger(skuId) ||
          skuId <= 0 ||
          typeof quantity !== 'number' ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > 99 ||
          requestedItems.has(skuId)
        ) {
          return error('VALIDATION_ERROR', 'Проверьте состав заказа.', 422)
        }
        const product = productFixtures.find((candidate) => candidate.id * 10 + 1 === skuId)
        if (!product || !product.active || !product.available)
          return error('SKU_UNAVAILABLE', 'Товар больше недоступен.', 409)
        if (quantity > fixtureQuantityLimit(product.id))
          return error('QUANTITY_CONFLICT', 'Количество товара изменилось.', 409)
        requestedItems.set(skuId, quantity)
      }
      const cart = activeCart()
      if (
        cart.size !== requestedItems.size ||
        [...requestedItems].some(([skuId, quantity]) => cart.get(skuId) !== quantity)
      ) {
        return error('CART_CHANGED', 'Корзина изменилась.', 409)
      }
      const publicId = `30000000-0000-4000-8000-${String(publicOrders.size + 1).padStart(12, '0')}`
      const publicOrder = publicOrderValue(publicId, requestedItems)
      createdOrders.set(requestId, { canonicalBody, publicId })
      publicOrders.set(publicId, publicOrder)
      persistOrders()
      if (readCookie(fixtureSessionCookieName) === 'customer') {
        accountOrderRecords.push({
          ...publicOrder,
          id: Math.max(0, ...accountOrderRecords.map((item) => item.id)) + 1,
          customer_name: body.customer_name.trim(),
          phone: body.phone,
          email: body.email as string | null,
          comment: body.comment as string | null,
          payment_method: 'PAY_ON_PICKUP',
          fulfillment_method: 'PICKUP',
        })
        persistAccountOrders()
      }
      cart.clear()
      persistCart(
        cart,
        cart === accountCart ? fixtureAccountCartStorageKey : fixtureGuestCartStorageKey,
      )
      return Response.json({ public_id: publicId }, { status: 201 })
    }
    if (cartRoot || cartItems || cartItemMatch) {
      const cart = activeCart()
      if (method !== 'GET' && new Headers(init?.headers).get('X-CSRF-Token') !== currentCsrfToken())
        return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
      if (cartRoot && method === 'GET') return cartResponse()
      if (cartRoot && method === 'DELETE') {
        cart.clear()
        persistCart(
          cart,
          cart === accountCart ? fixtureAccountCartStorageKey : fixtureGuestCartStorageKey,
        )
        return cartResponse()
      }
      if (cartItems && method === 'POST') {
        const body = requestBody(init)
        const skuId = body?.sku_id
        const quantity = body?.quantity
        if (
          typeof skuId !== 'number' ||
          !Number.isSafeInteger(skuId) ||
          typeof quantity !== 'number' ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > 99
        )
          return error('VALIDATION_ERROR', 'Проверьте товар и количество.', 422)
        const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
        if (!product) return error('SKU_NOT_FOUND', 'Товар не найден.', 404)
        if (!product.active || !product.available)
          return error('SKU_UNAVAILABLE', 'Товар недоступен.', 409)
        const nextQuantity = (cart.get(skuId) ?? 0) + quantity
        if (nextQuantity > fixtureQuantityLimit(product.id))
          return error('QUANTITY_CONFLICT', 'Нельзя добавить выбранное количество.', 409)
        cart.set(skuId, nextQuantity)
        persistCart(
          cart,
          cart === accountCart ? fixtureAccountCartStorageKey : fixtureGuestCartStorageKey,
        )
        return cartResponse()
      }
      if (cartItemMatch && method === 'PATCH') {
        const skuId = Number(cartItemMatch[1])
        const quantity = requestBody(init)?.quantity
        if (!cart.has(skuId))
          return error('CART_ITEM_NOT_FOUND', 'Позиция корзины не найдена.', 404)
        if (
          typeof quantity !== 'number' ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > 99
        )
          return error('VALIDATION_ERROR', 'Проверьте количество.', 422)
        const product = productFixtures.find((item) => item.id * 10 + 1 === skuId)
        if (!product) return error('SKU_NOT_FOUND', 'Товар не найден.', 404)
        if (!product.active || !product.available)
          return error('SKU_UNAVAILABLE', 'Товар недоступен.', 409)
        if (quantity > fixtureQuantityLimit(product.id))
          return error('QUANTITY_CONFLICT', 'Нельзя установить выбранное количество.', 409)
        cart.set(skuId, quantity)
        persistCart(
          cart,
          cart === accountCart ? fixtureAccountCartStorageKey : fixtureGuestCartStorageKey,
        )
        return cartResponse()
      }
      if (cartItemMatch && method === 'DELETE') {
        cart.delete(Number(cartItemMatch[1]))
        persistCart(
          cart,
          cart === accountCart ? fixtureAccountCartStorageKey : fixtureGuestCartStorageKey,
        )
        return cartResponse()
      }
      return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
    }
    if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
    if (scenario === 'error' && (products || detailMatch))
      return Response.json(
        { error: { code: 'UNAVAILABLE', message: 'Не удалось загрузить товары.' } },
        { status: 503 },
      )
    if (categories) return Response.json(catalogManagementFixture.publicCategories())
    if (filters)
      return Response.json({
        ...filterFixture,
        price_range: fixturePriceRange(
          scenario === 'empty'
            ? []
            : staffProductFixture.publicProducts(staffInventoryFixture.available),
        ),
        brands: catalogManagementFixture
          .brands()
          .filter((item) => item.is_active)
          .map((item) => ({ value: item.slug, label: item.name })),
      })
    if (detailMatch) {
      const detail =
        scenario === 'empty'
          ? undefined
          : fixtureProductDetail(
              detailMatch[1]!,
              staffProductFixture.publicProducts(staffInventoryFixture.available),
              catalogManagementFixture.publicCategories().items,
              (skuId) =>
                Math.min(
                  staffInventoryFixture.quantityLimit(skuId),
                  fixtureQuantityLimit(Math.floor(skuId / 10)),
                ),
              reviewFixture.rating,
            )
      return detail
        ? Response.json(detail)
        : Response.json(
            { error: { code: 'NOT_FOUND', message: 'Товар не найден.' } },
            { status: 404 },
          )
    }
    return Response.json(
      fixtureProductPage(
        url.searchParams,
        scenario === 'empty',
        staffProductFixture.publicProducts(staffInventoryFixture.available),
        catalogManagementFixture.publicCategories().items,
        reviewFixture.rating,
        reviewFixture.rawAverage,
      ),
    )
  }
}
