import { z } from 'zod'
import { parseCart } from '../../entities/cart/model'
import type { Cart } from '../../entities/cart/model'
import type { CurrentUser } from '../../entities/user/model'
import { api, ApiError } from '../../shared/api'
import {
  checkoutAttemptStorageKey,
  clearCheckoutAttemptStorage,
} from '../../shared/lib/checkout-attempt-storage'

const customerName = z
  .string()
  .trim()
  .min(2, 'Введите имя длиной не менее 2 символов.')
  .max(100, 'Имя слишком длинное.')

const phone = z
  .string()
  .trim()
  .superRefine((value, context) => {
    if (!value) {
      context.addIssue({ code: 'custom', message: 'Введите номер телефона.' })
      return
    }
    if (value.length > 32) {
      context.addIssue({ code: 'custom', message: 'Номер телефона слишком длинный.' })
      return
    }
    if (!/^\+?[\d\s()-]+$/.test(value)) {
      context.addIssue({ code: 'custom', message: 'Введите корректный номер телефона.' })
      return
    }
    const digits = value.replace(/\D/g, '')
    if (digits.length < 10 || digits.length > 15) {
      context.addIssue({ code: 'custom', message: 'Введите номер телефона из 10–15 цифр.' })
    }
  })

const email = z
  .string()
  .trim()
  .max(254, 'Электронная почта слишком длинная.')
  .refine(
    (value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    'Введите корректную электронную почту.',
  )
  .transform((value) => value.toLowerCase())

export const checkoutContactSchema = z.object({
  customer_name: customerName,
  phone,
  email,
  comment: z.string().trim().max(500, 'Комментарий не должен превышать 500 символов.'),
})

export type CheckoutContactValues = z.infer<typeof checkoutContactSchema>

export function checkoutContactDefaults(user?: CurrentUser): CheckoutContactValues {
  return {
    customer_name: user?.name ?? '',
    phone: '',
    email: user?.email ?? '',
    comment: '',
  }
}

export type CheckoutPreview = Cart

const clientRequestIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    'Некорректный идентификатор попытки заказа.',
  )

const orderCreateRequestSchema = z
  .object({
    client_request_id: clientRequestIdSchema,
    customer_name: z.string().min(1),
    phone: z.string().min(1),
    email: z.string().nullable(),
    comment: z.string().nullable(),
    payment_method: z.literal('PAY_ON_PICKUP'),
    items: z
      .array(
        z
          .object({
            sku_id: z.number().int().positive(),
            quantity: z.number().int().min(1).max(99),
          })
          .strict(),
      )
      .min(1),
  })
  .strict()

const storedOrderAttemptSchema = z
  .object({
    owner_id: z.number().int().positive().nullable(),
    request: orderCreateRequestSchema,
    status: z.enum(['ready', 'unknown']).default('ready'),
  })
  .strict()

const orderCreatedSchema = z.object({ public_id: clientRequestIdSchema }).passthrough()

export type OrderCreateRequest = Readonly<z.infer<typeof orderCreateRequestSchema>>
export type OrderAttempt = Readonly<{
  owner_id: number | null
  request: OrderCreateRequest
  status: 'ready' | 'unknown'
}>
export type OrderCreated = Readonly<{ public_id: string }>
export type CheckoutContactServerErrors = Partial<Record<keyof CheckoutContactValues, string>>
export type OrderSubmissionIssue =
  | { kind: 'validation'; fieldErrors: CheckoutContactServerErrors }
  | { kind: 'cart-conflict' }
  | { kind: 'session-expired' }
  | { kind: 'idempotency-conflict' }
export const orderAttemptStorageKey = checkoutAttemptStorageKey

export type CheckoutPreviewChange =
  | { kind: 'item-added'; skuId: number; name: string }
  | { kind: 'item-removed'; skuId: number; name: string }
  | { kind: 'quantity'; skuId: number; name: string; before: number; after: number }
  | { kind: 'price'; skuId: number; name: string; before: string; after: string }
  | { kind: 'availability'; skuId: number; name: string; before: boolean; after: boolean }
  | { kind: 'total'; before: string; after: string }

export function parseCheckoutPreview(value: unknown): CheckoutPreview {
  try {
    return parseCart(value)
  } catch {
    throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать результат проверки заказа.')
  }
}

export async function previewCheckout(): Promise<CheckoutPreview> {
  return parseCheckoutPreview(await api.request('/checkout/preview', { method: 'POST' }))
}

export function compareCheckoutPreview(
  before: Cart,
  after: CheckoutPreview,
): CheckoutPreviewChange[] {
  const changes: CheckoutPreviewChange[] = []
  const beforeBySku = new Map(before.items.map((item) => [item.sku_id, item]))
  const afterBySku = new Map(after.items.map((item) => [item.sku_id, item]))
  const skuIds = [...new Set([...beforeBySku.keys(), ...afterBySku.keys()])].sort(
    (left, right) => left - right,
  )

  for (const skuId of skuIds) {
    const previous = beforeBySku.get(skuId)
    const current = afterBySku.get(skuId)
    if (!previous && current) {
      changes.push({ kind: 'item-added', skuId, name: current.name })
      continue
    }
    if (previous && !current) {
      changes.push({ kind: 'item-removed', skuId, name: previous.name })
      continue
    }
    if (!previous || !current) continue
    if (previous.quantity !== current.quantity)
      changes.push({
        kind: 'quantity',
        skuId,
        name: current.name,
        before: previous.quantity,
        after: current.quantity,
      })
    if (previous.unit_price !== current.unit_price)
      changes.push({
        kind: 'price',
        skuId,
        name: current.name,
        before: previous.unit_price,
        after: current.unit_price,
      })
    if (previous.available !== current.available)
      changes.push({
        kind: 'availability',
        skuId,
        name: current.name,
        before: previous.available,
        after: current.available,
      })
  }
  if (before.total !== after.total)
    changes.push({ kind: 'total', before: before.total, after: after.total })
  return changes
}

export function previewCanBeConfirmed(preview: CheckoutPreview) {
  return preview.items.length > 0 && preview.items.every((item) => item.available)
}

function createClientRequestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function orderRequestBody(contacts: CheckoutContactValues, preview: CheckoutPreview) {
  return {
    customer_name: contacts.customer_name,
    phone: contacts.phone,
    email: contacts.email || null,
    comment: contacts.comment || null,
    payment_method: 'PAY_ON_PICKUP' as const,
    items: preview.items
      .map(({ sku_id, quantity }) => ({ sku_id, quantity }))
      .sort((left, right) => left.sku_id - right.sku_id),
  }
}

function sameOrderRequestBody(
  attempt: OrderAttempt,
  ownerId: number | null,
  body: ReturnType<typeof orderRequestBody>,
) {
  const request = attempt.request
  return (
    attempt.owner_id === ownerId &&
    request.customer_name === body.customer_name &&
    request.phone === body.phone &&
    request.email === body.email &&
    request.comment === body.comment &&
    request.payment_method === body.payment_method &&
    request.items.length === body.items.length &&
    request.items.every(
      (item, index) =>
        item.sku_id === body.items[index]?.sku_id && item.quantity === body.items[index]?.quantity,
    )
  )
}

function freezeOrderAttempt(value: z.infer<typeof storedOrderAttemptSchema>): OrderAttempt {
  value.request.items.forEach(Object.freeze)
  Object.freeze(value.request.items)
  Object.freeze(value.request)
  return Object.freeze(value)
}

export function ensureOrderAttempt(
  previous: OrderAttempt | undefined,
  ownerId: number | null,
  contacts: CheckoutContactValues,
  preview: CheckoutPreview,
  idFactory: () => string = createClientRequestId,
): OrderAttempt {
  const body = orderRequestBody(contacts, preview)
  if (previous && sameOrderRequestBody(previous, ownerId, body)) return previous
  return freezeOrderAttempt(
    storedOrderAttemptSchema.parse({
      owner_id: ownerId,
      request: { client_request_id: idFactory(), ...body },
      status: 'ready',
    }),
  )
}

export function markOrderAttemptUnknown(attempt: OrderAttempt): OrderAttempt {
  if (attempt.status === 'unknown') return attempt
  return freezeOrderAttempt({ ...attempt, status: 'unknown' })
}

export function contactsFromOrderAttempt(attempt: OrderAttempt): CheckoutContactValues {
  return {
    customer_name: attempt.request.customer_name,
    phone: attempt.request.phone,
    email: attempt.request.email ?? '',
    comment: attempt.request.comment ?? '',
  }
}

export function parseOrderCreated(value: unknown): OrderCreated {
  const parsed = orderCreatedSchema.safeParse(value)
  if (!parsed.success)
    throw new ApiError('INVALID_RESPONSE', 'Не удалось подтвердить создание заказа.')
  return { public_id: parsed.data.public_id }
}

export async function createOrder(attempt: OrderAttempt): Promise<OrderCreated> {
  return parseOrderCreated(await api.request('/orders', { method: 'POST', body: attempt.request }))
}

const serverContactMessages: Record<keyof CheckoutContactValues, string> = {
  customer_name: 'Проверьте имя получателя.',
  phone: 'Проверьте номер телефона.',
  email: 'Проверьте электронную почту.',
  comment: 'Проверьте комментарий к заказу.',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function contactErrorsFromDetails(details: unknown): CheckoutContactServerErrors {
  if (!isRecord(details) || !isRecord(details.fields)) return {}
  const result: CheckoutContactServerErrors = {}
  for (const field of Object.keys(serverContactMessages) as (keyof CheckoutContactValues)[]) {
    if (field in details.fields) result[field] = serverContactMessages[field]
  }
  return result
}

export function orderSubmissionIssue(error: unknown): OrderSubmissionIssue | undefined {
  if (!(error instanceof ApiError)) return undefined
  if (
    error.code === 'SESSION_EXPIRED' ||
    error.code === 'AUTH_SESSION_EXPIRED' ||
    error.status === 401
  ) {
    return { kind: 'session-expired' }
  }
  if (error.status === 422 || error.code === 'VALIDATION_ERROR') {
    return { kind: 'validation', fieldErrors: contactErrorsFromDetails(error.details) }
  }
  if (error.code === 'IDEMPOTENCY_CONFLICT') return { kind: 'idempotency-conflict' }
  if (error.status === 409) return { kind: 'cart-conflict' }
  return undefined
}

export function readOrderAttempt(storage: Storage | undefined): OrderAttempt | undefined {
  if (!storage) return undefined
  try {
    const value = storage.getItem(orderAttemptStorageKey)
    if (!value) return undefined
    return freezeOrderAttempt(storedOrderAttemptSchema.parse(JSON.parse(value) as unknown))
  } catch {
    try {
      storage.removeItem(orderAttemptStorageKey)
    } catch {
      /* storage is unavailable */
    }
    return undefined
  }
}

export function saveOrderAttempt(storage: Storage | undefined, attempt: OrderAttempt) {
  if (!storage) return
  try {
    storage.setItem(orderAttemptStorageKey, JSON.stringify(attempt))
  } catch {
    /* in-memory state remains usable */
  }
}

export function clearOrderAttempt(storage: Storage | undefined) {
  clearCheckoutAttemptStorage(storage)
}
