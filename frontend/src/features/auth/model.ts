import { z } from 'zod'
import { api, ApiError } from '../../shared/api'
import { parseCart } from '../../entities/cart/model'
import type { Cart } from '../../entities/cart/model'
import { getCurrentUser } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import { parseCartMergeSummary } from './cart-merge'
import type { CartMergeSummary } from './cart-merge'

const email = z
  .string()
  .trim()
  .min(1, 'Введите электронную почту.')
  .max(254, 'Электронная почта слишком длинная.')
  .email('Введите корректную электронную почту.')

const password = z.string().min(1, 'Введите пароль.').max(128, 'Пароль слишком длинный.')

export const loginSchema = z.object({ email, password })
export const emailRequestSchema = z.object({ email })
export const resetPasswordSchema = z
  .object({
    password: password.min(8, 'Пароль должен содержать не менее 8 символов.'),
    passwordConfirm: z.string().min(1, 'Повторите пароль.'),
  })
  .refine(({ password: value, passwordConfirm }) => value === passwordConfirm, {
    message: 'Пароли не совпадают.',
    path: ['passwordConfirm'],
  })
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>

const documentsRequired = 'Примите соглашение и подтвердите ознакомление с политикой.'

export const registerSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Введите имя длиной не менее 2 символов.')
      .max(100, 'Имя слишком длинное.'),
    email,
    password: password.min(8, 'Пароль должен содержать не менее 8 символов.'),
    passwordConfirm: z.string().min(1, 'Повторите пароль.'),
    documents_accepted: z.boolean().refine((accepted) => accepted, documentsRequired),
  })
  .refine(({ password: value, passwordConfirm }) => value === passwordConfirm, {
    message: 'Пароли не совпадают.',
    path: ['passwordConfirm'],
  })

export type LoginValues = z.infer<typeof loginSchema>
export type RegisterValues = z.infer<typeof registerSchema>
export type AuthField = keyof RegisterValues

export type LoginResult = {
  user: CurrentUser
  cart: Cart
  cartMerge?: CartMergeSummary
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function login(values: LoginValues): Promise<LoginResult> {
  const response = await api.request('/auth/login', {
    method: 'POST',
    body: { email: values.email.trim().toLowerCase(), password: values.password },
  })
  if (!isRecord(response) || !('cart' in response) || !('cart_merge' in response)) {
    throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать результат входа.')
  }
  let cart: Cart
  let cartMerge: CartMergeSummary
  try {
    cart = parseCart(response.cart)
    cartMerge = parseCartMergeSummary(response.cart_merge)
  } catch {
    throw new ApiError('INVALID_RESPONSE', 'Не удалось прочитать результат входа.')
  }
  const user = await getCurrentUser()
  if (!user) throw new ApiError('AUTH_SESSION_MISSING', 'Сессия не была создана.', 401)
  return { user, cart, ...(cartMerge.guestItemCount > 0 ? { cartMerge } : {}) }
}

export async function register(values: RegisterValues) {
  await api.request('/auth/register', {
    method: 'POST',
    body: {
      name: values.name.trim(),
      email: values.email.trim().toLowerCase(),
      password: values.password,
      documents_accepted: values.documents_accepted,
    },
  })
}

export async function logout() {
  await api.request('/auth/logout', { method: 'POST' })
}

export async function logoutAll() {
  await api.request('/auth/logout-all', { method: 'POST' })
}

type AuthErrorPresentation = {
  message?: string
  fields: Partial<Record<AuthField, string>>
}

const fieldMessages: Record<AuthField, Record<string, string>> = {
  name: {
    REQUIRED: 'Введите имя.',
    TOO_SHORT: 'Введите имя длиной не менее 2 символов.',
    TOO_LONG: 'Имя слишком длинное.',
  },
  email: {
    REQUIRED: 'Введите электронную почту.',
    INVALID: 'Введите корректную электронную почту.',
    TOO_LONG: 'Электронная почта слишком длинная.',
    ALREADY_REGISTERED: 'Аккаунт с такой почтой уже существует.',
  },
  password: {
    REQUIRED: 'Введите пароль.',
    TOO_SHORT: 'Пароль должен содержать не менее 8 символов.',
    TOO_LONG: 'Пароль слишком длинный.',
    WEAK: 'Выберите более надежный пароль.',
  },
  passwordConfirm: {},
  documents_accepted: { REQUIRED: documentsRequired, INVALID: documentsRequired },
}

function readFieldCode(value: unknown): string | undefined {
  if (typeof value === 'string') return value.toUpperCase()
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].toUpperCase()
  if (isRecord(value) && typeof value.code === 'string') return value.code.toUpperCase()
  return undefined
}

function safeFieldErrors(details: unknown) {
  if (!isRecord(details) || !isRecord(details.fields)) return {}
  const result: Partial<Record<AuthField, string>> = {}
  for (const field of Object.keys(fieldMessages) as AuthField[]) {
    const code = readFieldCode(details.fields[field])
    const message = code ? fieldMessages[field][code] : undefined
    if (message) result[field] = message
  }
  return result
}

export function presentAuthError(error: unknown): AuthErrorPresentation {
  if (!(error instanceof ApiError))
    return { message: 'Не удалось отправить форму. Попробуйте ещё раз.', fields: {} }

  const fields = safeFieldErrors(error.details)
  if (Object.keys(fields).length > 0) return { fields }

  if (error.code === 'INVALID_CREDENTIALS') return { message: 'Неверная почта или пароль.', fields }
  if (error.code === 'AUTH_SESSION_MISSING')
    return { message: 'Не удалось подтвердить вход. Попробуйте ещё раз.', fields }
  if (error.code === 'EMAIL_ALREADY_REGISTERED')
    return { fields: { email: 'Аккаунт с такой почтой уже существует.' } }
  if (error.code === 'ACCOUNT_BLOCKED')
    return { message: 'Доступ к аккаунту ограничен. Обратитесь в магазин.', fields }
  if (error.code === 'INVALID_EMAIL_TOKEN')
    return {
      message: 'Ссылка недействительна или срок её действия истёк. Запросите новое письмо.',
      fields,
    }
  if (error.code === 'MAIL_UNAVAILABLE')
    return { message: 'Отправка писем пока недоступна. Попробуйте позже.', fields }
  if (error.code === 'RATE_LIMITED' || error.status === 429)
    return { message: 'Слишком много попыток. Подождите и попробуйте ещё раз.', fields }
  if (error.code === 'NETWORK_ERROR')
    return {
      message: 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.',
      fields,
    }
  if (error.code === 'CSRF_REQUIRED' || error.code === 'CSRF_INVALID')
    return {
      message: 'Не удалось защитить отправку формы. Обновите страницу и попробуйте ещё раз.',
      fields,
    }
  return { message: 'Не удалось отправить форму. Попробуйте ещё раз.', fields }
}
