import { describe, expect, it } from 'vitest'
import { parseCurrentUser } from './model'

describe('current user model', () => {
  it('accepts a safe current-user representation', () => {
    expect(
      parseCurrentUser({ id: 7, name: ' Анна ', email: 'anna@example.com', role: 'CUSTOMER' }),
    ).toEqual({ id: 7, name: 'Анна', email: 'anna@example.com', role: 'CUSTOMER' })
  })

  it.each([
    null,
    { id: 0, name: 'Анна', email: 'anna@example.com', role: 'CUSTOMER' },
    { id: 1, name: '', email: 'anna@example.com', role: 'CUSTOMER' },
    { id: 1, name: 'Анна', email: 'invalid', role: 'CUSTOMER' },
    { id: 1, name: 'Анна', email: 'anna@example.com', role: 'ANONYMOUS' },
  ])('rejects an invalid current-user response', (value) => {
    expect(() => parseCurrentUser(value)).toThrow('Не удалось прочитать данные пользователя.')
  })
})
