type FixtureUserRole = 'CUSTOMER' | 'STAFF' | 'ADMIN'
type FixtureAdminUser = {
  id: number
  name: string
  email: string
  role: FixtureUserRole
  is_blocked: boolean
  created_at: string
  updated_at: string
}

const seededUsers: FixtureAdminUser[] = [
  {
    id: 1,
    name: 'Анна Соколова',
    email: 'customer@example.com',
    role: 'CUSTOMER',
    is_blocked: false,
    created_at: '2026-08-10T02:00:00Z',
    updated_at: '2026-09-20T02:00:00Z',
  },
  {
    id: 2,
    name: 'Ирина Морозова',
    email: 'staff@example.com',
    role: 'STAFF',
    is_blocked: false,
    created_at: '2026-08-01T02:00:00Z',
    updated_at: '2026-09-22T02:00:00Z',
  },
  {
    id: 3,
    name: 'Мария Волкова',
    email: 'admin@example.com',
    role: 'ADMIN',
    is_blocked: false,
    created_at: '2026-07-15T02:00:00Z',
    updated_at: '2026-09-25T02:00:00Z',
  },
  ...Array.from({ length: 10 }, (_, index): FixtureAdminUser => ({
    id: index + 4,
    name: ['Елена Ким', 'Максим Орлов', 'Ольга Ли', 'Сергей Пак', 'Наталья Чен'][index % 5]!,
    email: `user${index + 4}@example.com`,
    role: index === 9 ? 'ADMIN' : index % 4 === 0 ? 'STAFF' : 'CUSTOMER',
    is_blocked: index === 5,
    created_at: new Date(Date.UTC(2026, 7, 12 + index, 2)).toISOString(),
    updated_at: new Date(Date.UTC(2026, 8, 12 + index, 2)).toISOString(),
  })),
]

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function createAdminUsersFixture() {
  let users = seededUsers.map((item) => ({ ...item }))
  const error = (code: string, message: string, status: number) =>
    Response.json({ error: { code, message } }, { status })
  const byId = (id: number) => users.find((item) => item.id === id)
  const update = (next: FixtureAdminUser) => {
    users = users.map((item) => (item.id === next.id ? next : item))
    return next
  }

  const handle = async (
    url: URL,
    init: RequestInit | undefined,
    role: string | undefined,
    actorId: number | undefined,
    csrfValid: boolean,
    scenario: string,
  ): Promise<Response | undefined> => {
    const root = url.pathname.endsWith('/admin/users')
    const roleMatch = url.pathname.match(/\/admin\/users\/(\d+)\/role$/)
    const blockMatch = url.pathname.match(/\/admin\/users\/(\d+)\/(block|unblock)$/)
    if (!root && !roleMatch && !blockMatch) return undefined
    if (!role) return error('AUTH_REQUIRED', 'Требуется вход.', 401)
    if (role !== 'ADMIN') return error('FORBIDDEN', 'Недостаточно прав.', 403)
    const method = init?.method ?? 'GET'
    if (method !== 'GET' && !csrfValid)
      return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
    if (scenario === 'error') return error('UNAVAILABLE', 'Пользователи временно недоступны.', 503)

    if (root) {
      if (method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('page_size') ?? '10')
      const q = (url.searchParams.get('q') ?? '').trim().toLocaleLowerCase('ru-RU')
      const roleFilter = url.searchParams.get('role')
      const status = url.searchParams.get('status')
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 100 ||
        (roleFilter !== null && !['CUSTOMER', 'STAFF', 'ADMIN'].includes(roleFilter)) ||
        (status !== null && !['active', 'blocked'].includes(status))
      )
        return error('VALIDATION_ERROR', 'Некорректные параметры списка.', 422)
      const source = (scenario === 'empty' ? [] : users).filter(
        (item) =>
          (!q || `${item.name} ${item.email}`.toLocaleLowerCase('ru-RU').includes(q)) &&
          (!roleFilter || item.role === roleFilter) &&
          (!status || (status === 'blocked') === item.is_blocked),
      )
      return Response.json({
        items: source.slice((page - 1) * pageSize, page * pageSize),
        total: source.length,
        page,
        page_size: pageSize,
      })
    }

    const id = Number((roleMatch || blockMatch)?.[1])
    const current = byId(id)
    if (!current) return error('USER_NOT_FOUND', 'Пользователь не найден.', 404)
    if (actorId === id)
      return error('SELF_ADMIN_CHANGE', 'Нельзя изменить собственный административный доступ.', 409)
    if (roleMatch) {
      if (method !== 'PATCH' || typeof init?.body !== 'string')
        return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      let value: unknown
      try {
        value = JSON.parse(init.body)
      } catch {
        return error('VALIDATION_ERROR', 'Проверьте роль.', 422)
      }
      const nextRole = record(value) ? value.role : undefined
      if (typeof nextRole !== 'string' || !['CUSTOMER', 'STAFF', 'ADMIN'].includes(nextRole))
        return error('VALIDATION_ERROR', 'Проверьте роль.', 422)
      if (
        current.role === 'ADMIN' &&
        nextRole !== 'ADMIN' &&
        users.filter((item) => item.role === 'ADMIN' && !item.is_blocked).length === 1
      )
        return error('LAST_ADMIN', 'Нужен хотя бы один активный администратор.', 409)
      return Response.json(
        update({
          ...current,
          role: nextRole as FixtureUserRole,
          updated_at: new Date().toISOString(),
        }),
      )
    }
    if (method !== 'POST' || !blockMatch)
      return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
    const blocked = blockMatch[2] === 'block'
    if (
      current.role === 'ADMIN' &&
      blocked &&
      users.filter((item) => item.role === 'ADMIN' && !item.is_blocked).length === 1
    )
      return error('LAST_ADMIN', 'Нужен хотя бы один активный администратор.', 409)
    return Response.json(
      update({ ...current, is_blocked: blocked, updated_at: new Date().toISOString() }),
    )
  }

  return {
    handle,
    roleOf: (id: number) => byId(id)?.role,
    isBlocked: (id: number) => byId(id)?.is_blocked ?? false,
    updateIdentity: (id: number, name: string, email: string) => {
      const current = byId(id)
      if (current) update({ ...current, name, email, updated_at: new Date().toISOString() })
    },
  }
}
