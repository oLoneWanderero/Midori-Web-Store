import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  adminUserRoles,
  adminUsersKey,
  adminUsersQuery,
  changeAdminUserBlock,
  changeAdminUserRole,
} from '../entities/admin/users'
import type { AdminUser } from '../entities/admin/users'
import { currentUserQuery } from '../entities/user/model'
import type { UserRole } from '../entities/user/model'
import { formatOrderDateTime } from '../entities/order/presentation'
import { managementError } from '../features/admin/management-forms'
import {
  Breadcrumbs,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  PaginationLinks,
  Select,
} from '../shared/ui'
import './management.css'

const pageSize = 10
const roleLabels: Record<UserRole, string> = {
  CUSTOMER: 'Покупатель',
  STAFF: 'Сотрудник',
  ADMIN: 'Администратор',
}
const readPage = (value: string | null) => (value && /^[1-9]\d*$/.test(value) ? Number(value) : 1)
const readRole = (value: string | null) =>
  adminUserRoles.includes(value as UserRole) ? (value as UserRole) : ''
const readStatus = (value: string | null) =>
  value === 'active' || value === 'blocked' ? value : ''
function usersUrl(page: number, query: string, role: string, status: string) {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (role) params.set('role', role.toLowerCase())
  if (status) params.set('status', status)
  if (page > 1) params.set('page', String(page))
  const value = params.toString()
  return value ? `?${value}` : ''
}

function UserRow({
  user,
  ownId,
  onBlock,
  onChanged,
}: {
  user: AdminUser
  ownId: number | undefined
  onBlock: (user: AdminUser, command: 'block' | 'unblock') => void
  onChanged: () => void
}) {
  const [role, setRole] = useState<UserRole>(user.role)
  const [error, setError] = useState<string>()
  const roleMutation = useMutation({
    mutationFn: () => changeAdminUserRole(user.id, role),
    onSuccess: () => {
      setError(undefined)
      onChanged()
    },
    onError: (value) => setError(managementError(value)),
  })
  const own = ownId === user.id
  return (
    <article className="ui-list-row management-user-row">
      <div className="management-user-row__identity">
        <h2>{user.name}</h2>
        <p>{user.email}</p>
        <p>Создан: {formatOrderDateTime(user.created_at)}</p>
        <span className={`management-status ${user.is_blocked ? '' : 'management-status--active'}`}>
          {user.is_blocked ? 'Заблокирован' : 'Активен'}
        </span>
      </div>
      <div className="management-user-row__controls">
        <Select
          label="Системная роль"
          value={role}
          onChange={(event) => setRole(event.target.value as UserRole)}
          disabled={own || user.is_blocked}
        >
          {adminUserRoles.map((item) => (
            <option key={item} value={item}>
              {roleLabels[item]}
            </option>
          ))}
        </Select>
        <div className="management-user-row__actions">
          <Button
            variant="secondary"
            onClick={() => {
              setError(undefined)
              roleMutation.mutate()
            }}
            loading={roleMutation.isPending}
            disabled={own || user.is_blocked || role === user.role}
          >
            Сменить роль
          </Button>
          <Button
            variant="ghost"
            disabled={own}
            onClick={() => onBlock(user, user.is_blocked ? 'unblock' : 'block')}
          >
            {user.is_blocked ? 'Разблокировать' : 'Заблокировать'}
          </Button>
        </div>
      </div>
      {own && (
        <p className="management-user-row__note">Собственную роль и доступ изменять нельзя.</p>
      )}
      {error && (
        <p
          className="management-alert management-alert--error management-user-row__error"
          role="alert"
        >
          {error}
        </p>
      )}
    </article>
  )
}

export function AdminUsersPage() {
  const [params, setParams] = useSearchParams()
  const page = readPage(params.get('page'))
  const query = (params.get('q') ?? '').trim().slice(0, 120)
  const role = readRole(params.get('role')?.toUpperCase() ?? null)
  const status = readStatus(params.get('status'))
  const users = useQuery(adminUsersQuery(page, query, role, status, pageSize))
  const current = useQuery(currentUserQuery)
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<{ user: AdminUser; command: 'block' | 'unblock' }>()
  const [commandError, setCommandError] = useState<string>()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const outOfRange = Boolean(
    users.data && users.data.total > 0 && users.data.items.length === 0 && page > 1,
  )
  useEffect(() => {
    if (outOfRange)
      setParams(usersUrl(1, query, role, status).replace(/^\?/, ''), { replace: true })
  }, [outOfRange, query, role, setParams, status])
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: adminUsersKey })
  }
  const blockMutation = useMutation({
    mutationFn: ({ user, command }: { user: AdminUser; command: 'block' | 'unblock' }) =>
      changeAdminUserBlock(user.id, command),
    onSuccess: () => {
      setPending(undefined)
      setCommandError(undefined)
      refresh()
    },
    onError: (error) => {
      setPending(undefined)
      setCommandError(managementError(error))
    },
  })
  const updateFilters = (nextRole = role, nextStatus = status, nextQuery = query) =>
    setParams(usersUrl(1, nextQuery, nextRole, nextStatus).replace(/^\?/, ''))
  const confirmationDescription = pending
    ? [
        `${pending.user.name} (${pending.user.email}).`,
        pending.command === 'block'
          ? 'Все активные сеансы пользователя будут завершены. Войти снова он сможет только после разблокировки.'
          : 'Пользователь сможет снова войти в аккаунт.',
      ].join(' ')
    : ''

  return (
    <div className="container management-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Администрирование', to: '/admin' },
          { label: 'Пользователи' },
        ]}
      />
      <header className="management-heading">
        <div>
          <p className="eyebrow">АДМИНИСТРИРОВАНИЕ</p>
          <h1>Пользователи</h1>
          <p>Роли и доступ к учётным записям покупателей и сотрудников.</p>
        </div>
      </header>
      {commandError && (
        <p className="management-alert management-alert--error" role="alert">
          {commandError}
        </p>
      )}
      <form
        className="management-filters"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          updateFilters(
            role,
            status,
            String(data.get('q') ?? '')
              .trim()
              .slice(0, 120),
          )
        }}
      >
        <Input label="Поиск по имени или почте" name="q" defaultValue={query} maxLength={120} />
        <Select
          label="Роль"
          value={role}
          onChange={(event) => updateFilters(readRole(event.target.value || null))}
        >
          <option value="">Все роли</option>
          {adminUserRoles.map((item) => (
            <option key={item} value={item}>
              {roleLabels[item]}
            </option>
          ))}
        </Select>
        <Select
          label="Доступ"
          value={status}
          onChange={(event) => updateFilters(role, readStatus(event.target.value))}
        >
          <option value="">Любой доступ</option>
          <option value="active">Активные</option>
          <option value="blocked">Заблокированные</option>
        </Select>
        <button className="ui-button ui-button--secondary" type="submit">
          Найти
        </button>
      </form>
      {users.isPending || outOfRange ? (
        <LoadingState label="Загружаем пользователей…" />
      ) : !users.data ? (
        <ErrorState
          title="Не удалось загрузить пользователей"
          onRetry={() => {
            void users.refetch()
          }}
          retrying={users.isFetching}
        />
      ) : users.data.total === 0 ? (
        <EmptyState title="Пользователи не найдены" description="Измените поиск или фильтры." />
      ) : (
        <>
          <section className="management-list" aria-label="Пользователи магазина">
            {users.data.items.map((user) => (
              <UserRow
                key={user.id}
                user={user}
                ownId={current.data?.id}
                onBlock={(item, command) => {
                  setCommandError(undefined)
                  setPending({ user: item, command })
                }}
                onChanged={refresh}
              />
            ))}
          </section>
          <PaginationLinks
            label="Страницы пользователей"
            page={page}
            totalPages={Math.ceil(users.data.total / pageSize)}
            pageUrl={(nextPage) => usersUrl(nextPage, query, role, status)}
          />
        </>
      )}
      <Dialog
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open && !blockMutation.isPending) setPending(undefined)
        }}
        title={
          pending?.command === 'block'
            ? 'Заблокировать пользователя?'
            : 'Разблокировать пользователя?'
        }
        description={confirmationDescription}
        initialFocusRef={cancelRef}
      >
        <div className="management-dialog-actions">
          <Button
            loading={blockMutation.isPending}
            onClick={() => {
              if (pending) blockMutation.mutate(pending)
            }}
          >
            {pending?.command === 'block' ? 'Заблокировать' : 'Разблокировать'}
          </Button>
          <Button
            ref={cancelRef}
            variant="ghost"
            onClick={() => setPending(undefined)}
            disabled={blockMutation.isPending}
          >
            Отмена
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
