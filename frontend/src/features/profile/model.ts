import { z } from 'zod'
import { ApiError } from '../../shared/api'

export const profileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Введите имя длиной не менее 2 символов.')
    .max(100, 'Имя слишком длинное.'),
  email: z
    .string()
    .trim()
    .min(1, 'Введите электронную почту.')
    .max(254, 'Электронная почта слишком длинная.')
    .email('Введите корректную электронную почту.'),
})

export type ProfileValues = z.infer<typeof profileSchema>
export type ProfileField = keyof ProfileValues

export const deleteAccountSchema = z.object({
  password: z.string().min(8, 'Введите текущий пароль.').max(128, 'Пароль слишком длинный.'),
})

export function presentAccountDeletionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'INVALID_PASSWORD') return 'Текущий пароль указан неверно.'
    if (error.code === 'LAST_ADMIN')
      return 'Нельзя удалить последнего администратора. Сначала назначьте другого администратора.'
    if (error.code === 'ACCOUNT_CHANGED')
      return 'Данные аккаунта изменились. Обновите страницу и попробуйте ещё раз.'
    if (error.code === 'RATE_LIMITED') return 'Слишком много попыток. Попробуйте позже.'
    if (error.code === 'CSRF_REQUIRED' || error.code === 'CSRF_INVALID')
      return 'Обновите страницу и повторите удаление.'
    if (error.code === 'NETWORK_ERROR')
      return 'Не удалось подтвердить удаление. Проверьте соединение и обновите страницу перед повторной попыткой.'
  }
  return 'Не удалось удалить аккаунт. Попробуйте ещё раз.'
}

type ProfileErrorPresentation = { message?: string; fields: Partial<Record<ProfileField, string>> }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fieldCode(value: unknown) {
  if (typeof value === 'string') return value.toUpperCase()
  if (record(value) && typeof value.code === 'string') return value.code.toUpperCase()
  return undefined
}

export function presentProfileError(error: unknown): ProfileErrorPresentation {
  if (!(error instanceof ApiError))
    return { message: 'Не удалось сохранить данные. Попробуйте ещё раз.', fields: {} }
  const fields: Partial<Record<ProfileField, string>> = {}
  if (record(error.details) && record(error.details.fields)) {
    const nameCode = fieldCode(error.details.fields.name)
    const emailCode = fieldCode(error.details.fields.email)
    if (nameCode === 'REQUIRED' || nameCode === 'TOO_SHORT' || nameCode === 'INVALID')
      fields.name = 'Введите имя длиной не менее 2 символов.'
    if (nameCode === 'TOO_LONG') fields.name = 'Имя слишком длинное.'
    if (emailCode === 'REQUIRED' || emailCode === 'INVALID')
      fields.email =
        emailCode === 'REQUIRED'
          ? 'Введите электронную почту.'
          : 'Введите корректную электронную почту.'
    if (emailCode === 'TOO_LONG') fields.email = 'Электронная почта слишком длинная.'
    if (emailCode === 'ALREADY_REGISTERED') fields.email = 'Аккаунт с такой почтой уже существует.'
  }
  if (Object.keys(fields).length > 0) return { fields }
  if (error.code === 'EMAIL_ALREADY_REGISTERED')
    return { fields: { email: 'Аккаунт с такой почтой уже существует.' } }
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
  return { message: 'Не удалось сохранить данные. Попробуйте ещё раз.', fields }
}
