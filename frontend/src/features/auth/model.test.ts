import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api'
import { loginSchema, presentAuthError, registerSchema } from './model'

describe('auth form model', () => {
  it('trims accepted account data', () => {
    expect(loginSchema.parse({ email: '  user@example.com ', password: 'secret' })).toEqual({
      email: 'user@example.com',
      password: 'secret',
    })
    expect(
      registerSchema.parse({
        name: '  Анна  ',
        email: ' user@example.com ',
        password: 'password1',
        passwordConfirm: 'password1',
        documents_accepted: true,
      }),
    ).toMatchObject({ name: 'Анна', email: 'user@example.com' })
  })

  it('rejects invalid email, a short password, and mismatched confirmation', () => {
    const result = registerSchema.safeParse({
      name: 'А',
      email: 'invalid',
      password: 'short',
      passwordConfirm: 'different',
      documents_accepted: true,
    })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.flatten().fieldErrors).toMatchObject({
      name: ['Введите имя длиной не менее 2 символов.'],
      email: ['Введите корректную электронную почту.'],
      password: ['Пароль должен содержать не менее 8 символов.'],
      passwordConfirm: ['Пароли не совпадают.'],
    })
  })

  it('maps only allowlisted server field codes', () => {
    const presented = presentAuthError(
      new ApiError('VALIDATION_ERROR', 'private message', 422, {
        fields: {
          email: 'ALREADY_REGISTERED',
          password: { code: 'WEAK' },
          name: 'PRIVATE_INTERNAL_CODE',
          internal: 'REQUIRED',
        },
      }),
    )
    expect(presented).toEqual({
      fields: {
        email: 'Аккаунт с такой почтой уже существует.',
        password: 'Выберите более надежный пароль.',
      },
    })
    expect(JSON.stringify(presented)).not.toContain('private')
  })

  it('replaces server messages with a safe form-level message', () => {
    expect(presentAuthError(new ApiError('INVALID_CREDENTIALS', 'database detail', 401))).toEqual({
      message: 'Неверная почта или пароль.',
      fields: {},
    })
    expect(presentAuthError(new ApiError('AUTH_SESSION_MISSING', 'cookie detail', 401))).toEqual({
      message: 'Не удалось подтвердить вход. Попробуйте ещё раз.',
      fields: {},
    })
    expect(presentAuthError(new ApiError('UNKNOWN', 'stack trace', 500))).toEqual({
      message: 'Не удалось отправить форму. Попробуйте ещё раз.',
      fields: {},
    })
  })
})
