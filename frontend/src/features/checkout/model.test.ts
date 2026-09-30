import { afterEach, describe, expect, it } from 'vitest'
import type { Cart } from '../../entities/cart/model'
import { ApiError } from '../../shared/api'
import {
  checkoutContactDefaults,
  checkoutContactSchema,
  clearOrderAttempt,
  compareCheckoutPreview,
  contactsFromOrderAttempt,
  ensureOrderAttempt,
  markOrderAttemptUnknown,
  orderAttemptStorageKey,
  orderSubmissionIssue,
  parseCheckoutPreview,
  parseOrderCreated,
  previewCanBeConfirmed,
  readOrderAttempt,
  saveOrderAttempt,
} from './model'

const cart: Cart = {
  items: [
    {
      sku_id: 21,
      product_slug: 'matcha-tea-yama',
      name: 'Матча Yama',
      image_url: null,
      quantity: 2,
      unit_price: '255.00',
      line_total: '510.00',
      available: true,
    },
    {
      sku_id: 31,
      product_slug: 'vitamin-c-aki-16',
      name: 'Витамин C Aki',
      image_url: null,
      quantity: 1,
      unit_price: '1305.00',
      line_total: '1305.00',
      available: true,
    },
  ],
  total_quantity: 3,
  total: '1815.00',
  currency: 'RUB',
}

describe('checkout contact model', () => {
  it('normalizes valid guest contacts and keeps optional values empty', () => {
    expect(
      checkoutContactSchema.parse({
        customer_name: '  Анна Соколова ',
        phone: ' +7 (914) 123-45-67 ',
        email: ' CUSTOMER@EXAMPLE.COM ',
        comment: '  Позвоните перед выдачей. ',
      }),
    ).toEqual({
      customer_name: 'Анна Соколова',
      phone: '+7 (914) 123-45-67',
      email: 'customer@example.com',
      comment: 'Позвоните перед выдачей.',
    })
    expect(
      checkoutContactSchema.parse({
        customer_name: 'Анна',
        phone: '89141234567',
        email: '',
        comment: '',
      }),
    ).toMatchObject({ email: '', comment: '' })
  })

  it('rejects malformed contacts and an oversized comment', () => {
    const result = checkoutContactSchema.safeParse({
      customer_name: 'А',
      phone: 'call-me',
      email: 'invalid',
      comment: 'x'.repeat(501),
    })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.flatten().fieldErrors).toMatchObject({
      customer_name: ['Введите имя длиной не менее 2 символов.'],
      phone: ['Введите корректный номер телефона.'],
      email: ['Введите корректную электронную почту.'],
      comment: ['Комментарий не должен превышать 500 символов.'],
    })
  })

  it('prefills only the contacts available in an account', () => {
    expect(
      checkoutContactDefaults({ id: 7, name: 'Анна', email: 'anna@example.com', role: 'CUSTOMER' }),
    ).toEqual({
      customer_name: 'Анна',
      phone: '',
      email: 'anna@example.com',
      comment: '',
    })
  })
})

describe('checkout preview model', () => {
  it('reports item, quantity, price, availability and total changes deterministically', () => {
    const preview: Cart = {
      items: [
        {
          ...cart.items[0]!,
          quantity: 1,
          unit_price: '275.00',
          line_total: '275.00',
          available: false,
        },
        {
          sku_id: 41,
          product_slug: 'rice-mask-haru',
          name: 'Рисовая маска Haru',
          image_url: null,
          quantity: 1,
          unit_price: '340.00',
          line_total: '340.00',
          available: true,
        },
      ],
      total_quantity: 2,
      total: '615.00',
      currency: 'RUB',
    }
    expect(compareCheckoutPreview(cart, preview)).toEqual([
      { kind: 'quantity', skuId: 21, name: 'Матча Yama', before: 2, after: 1 },
      { kind: 'price', skuId: 21, name: 'Матча Yama', before: '255.00', after: '275.00' },
      { kind: 'availability', skuId: 21, name: 'Матча Yama', before: true, after: false },
      { kind: 'item-removed', skuId: 31, name: 'Витамин C Aki' },
      { kind: 'item-added', skuId: 41, name: 'Рисовая маска Haru' },
      { kind: 'total', before: '1815.00', after: '615.00' },
    ])
    expect(previewCanBeConfirmed(preview)).toBe(false)
  })

  it('accepts an unchanged available preview and rejects malformed totals', () => {
    expect(compareCheckoutPreview(cart, cart)).toEqual([])
    expect(previewCanBeConfirmed(cart)).toBe(true)
    expect(() => parseCheckoutPreview({ ...cart, total: 1815 })).toThrow(
      'Не удалось прочитать результат проверки заказа.',
    )
  })
})

describe('order attempt model', () => {
  afterEach(() => sessionStorage.clear())

  const contacts = checkoutContactSchema.parse({
    customer_name: 'Анна Соколова',
    phone: '+7 (914) 123-45-67',
    email: '',
    comment: '',
  })
  const firstId = '10000000-0000-4000-8000-000000000001'
  const secondId = '20000000-0000-4000-8000-000000000002'

  it('creates an immutable request snapshot without client prices', () => {
    const attempt = ensureOrderAttempt(
      undefined,
      null,
      contacts,
      { ...cart, items: [...cart.items].reverse() },
      () => firstId,
    )
    expect(attempt).toEqual({
      owner_id: null,
      status: 'ready',
      request: {
        client_request_id: firstId,
        customer_name: 'Анна Соколова',
        phone: '+7 (914) 123-45-67',
        email: null,
        comment: null,
        payment_method: 'PAY_ON_PICKUP',
        items: [
          { sku_id: 21, quantity: 2 },
          { sku_id: 31, quantity: 1 },
        ],
      },
    })
    expect(JSON.stringify(attempt)).not.toContain('unit_price')
    expect(JSON.stringify(attempt)).not.toContain('total')
    expect(Object.isFrozen(attempt.request.items)).toBe(true)
  })

  it('reuses the key and exact snapshot until canonical request data changes', () => {
    const first = ensureOrderAttempt(undefined, 7, contacts, cart, () => firstId)
    const priceChanged = {
      ...cart,
      items: cart.items.map((item) => ({ ...item, unit_price: '999.00', line_total: '999.00' })),
      total: '1998.00',
    }
    const repeated = ensureOrderAttempt(first, 7, contacts, priceChanged, () => secondId)
    expect(repeated).toBe(first)

    const quantityChanged = {
      ...cart,
      items: cart.items.map((item, index) => (index === 0 ? { ...item, quantity: 3 } : item)),
    }
    const next = ensureOrderAttempt(first, 7, contacts, quantityChanged, () => secondId)
    expect(next.request.client_request_id).toBe(secondId)
    expect(
      ensureOrderAttempt(first, 8, contacts, cart, () => secondId).request.client_request_id,
    ).toBe(secondId)
  })

  it('restores a valid attempt and discards malformed storage', () => {
    const attempt = ensureOrderAttempt(undefined, null, contacts, cart, () => firstId)
    saveOrderAttempt(sessionStorage, attempt)
    expect(readOrderAttempt(sessionStorage)).toEqual(attempt)

    sessionStorage.setItem(orderAttemptStorageKey, '{"request":"broken"}')
    expect(readOrderAttempt(sessionStorage)).toBeUndefined()
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()

    saveOrderAttempt(sessionStorage, attempt)
    clearOrderAttempt(sessionStorage)
    expect(sessionStorage.getItem(orderAttemptStorageKey)).toBeNull()
  })

  it('preserves the request while marking an unknown result and validates confirmation', () => {
    const attempt = ensureOrderAttempt(undefined, null, contacts, cart, () => firstId)
    const unknown = markOrderAttemptUnknown(attempt)
    expect(unknown.status).toBe('unknown')
    expect(unknown.request).toBe(attempt.request)
    expect(contactsFromOrderAttempt(unknown)).toEqual(contacts)
    expect(parseOrderCreated({ public_id: secondId, status: 'NEW' })).toEqual({
      public_id: secondId,
    })
    expect(() => parseOrderCreated({ public_id: 'not-a-uuid' })).toThrow(
      'Не удалось подтвердить создание заказа.',
    )
  })
})

describe('order submission errors', () => {
  it('maps only known validation fields to safe messages', () => {
    const issue = orderSubmissionIssue(
      new ApiError('VALIDATION_ERROR', 'private detail', 422, {
        fields: { phone: 'INVALID', email: 'INVALID', internal_note: 'SECRET' },
      }),
    )
    expect(issue).toEqual({
      kind: 'validation',
      fieldErrors: { phone: 'Проверьте номер телефона.', email: 'Проверьте электронную почту.' },
    })
    expect(JSON.stringify(issue)).not.toContain('SECRET')
  })

  it('separates cart, idempotency and expired-session failures', () => {
    expect(orderSubmissionIssue(new ApiError('QUANTITY_CONFLICT', 'private', 409))).toEqual({
      kind: 'cart-conflict',
    })
    expect(orderSubmissionIssue(new ApiError('IDEMPOTENCY_CONFLICT', 'private', 409))).toEqual({
      kind: 'idempotency-conflict',
    })
    expect(orderSubmissionIssue(new ApiError('SESSION_EXPIRED', 'private', 401))).toEqual({
      kind: 'session-expired',
    })
    expect(orderSubmissionIssue(new ApiError('UNAVAILABLE', 'private', 503))).toBeUndefined()
  })
})
