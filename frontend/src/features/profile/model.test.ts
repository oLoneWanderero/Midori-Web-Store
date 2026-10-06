import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api'
import { presentProfileError, profileSchema } from './model'

describe('profile form model', () => {
  it('normalizes valid profile contacts', () => {
    expect(profileSchema.parse({ name: ' Анна ', email: 'ANNA@example.com' })).toEqual({
      name: 'Анна',
      email: 'ANNA@example.com',
    })
  })

  it('rejects invalid values and presents only known server fields', () => {
    expect(profileSchema.safeParse({ name: 'А', email: 'invalid' }).success).toBe(false)
    expect(
      presentProfileError(
        new ApiError('VALIDATION_ERROR', 'private detail', 422, {
          fields: { email: 'ALREADY_REGISTERED', internal: 'SECRET' },
        }),
      ),
    ).toEqual({ fields: { email: 'Аккаунт с такой почтой уже существует.' } })
    expect(presentProfileError(new ApiError('UNKNOWN', 'private detail', 500))).toEqual({
      message: 'Не удалось сохранить данные. Попробуйте ещё раз.',
      fields: {},
    })
  })
})
