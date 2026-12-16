import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, Outlet, useLocation } from 'react-router'
import { currentUserQuery } from '../../entities/user/model'
import type { UserRole } from '../../entities/user/model'
import { ApiError } from '../../shared/api'
import { ErrorState, LoadingState } from '../../shared/ui'
import type { LoginNavigationState } from './navigation'
import { signedOutTransitionKey } from './session-cache'

type AccessGateProps = { roles?: readonly UserRole[] }
type AccessFailure = 'blocked' | 'expired' | 'forbidden' | 'unavailable'

function failureKind(error: unknown): AccessFailure {
  if (!(error instanceof ApiError)) return 'unavailable'
  if (error.code === 'ACCOUNT_BLOCKED' || error.code === 'USER_BLOCKED') return 'blocked'
  if (
    error.code === 'SESSION_EXPIRED' ||
    error.code === 'AUTH_SESSION_EXPIRED' ||
    error.status === 401
  )
    return 'expired'
  if (error.status === 403) return 'forbidden'
  return 'unavailable'
}

function AccessMessage({
  kind,
  returnTo,
}: {
  kind: Exclude<AccessFailure, 'unavailable'>
  returnTo: string
}) {
  if (kind === 'expired') {
    const state: LoginNavigationState = { returnTo, reason: 'expired' }
    return (
      <div className="container container--narrow message-page" role="alert">
        <p className="eyebrow">401</p>
        <h1>Сеанс завершен</h1>
        <p className="intro">Войдите снова, чтобы продолжить работу с закрытым разделом.</p>
        <Link className="action-link" to="/login" state={state}>
          Войти снова
        </Link>
      </div>
    )
  }
  if (kind === 'blocked') {
    return (
      <div className="container container--narrow message-page" role="alert">
        <p className="eyebrow">АККАУНТ</p>
        <h1>Доступ к аккаунту ограничен</h1>
        <p className="intro">Обратитесь в магазин, чтобы уточнить статус аккаунта.</p>
        <Link className="action-link" to="/catalog">
          Перейти в каталог
        </Link>
      </div>
    )
  }
  return (
    <div className="container container--narrow message-page" role="alert">
      <p className="eyebrow">403</p>
      <h1>Недостаточно прав</h1>
      <p className="intro">Этот раздел недоступен для вашей учетной записи.</p>
      <Link className="action-link" to="/">
        На главную
      </Link>
    </div>
  )
}

export function AccessGate({ roles }: AccessGateProps) {
  const location = useLocation()
  const queryClient = useQueryClient()
  const currentUser = useQuery({ ...currentUserQuery, refetchOnMount: 'always' })
  const returnTo = `${location.pathname}${location.search}${location.hash}`

  if (currentUser.isPending)
    return (
      <div className="container container--narrow message-page">
        <LoadingState label="Проверяем доступ…" />
      </div>
    )
  if (currentUser.isError) {
    const kind = failureKind(currentUser.error)
    if (kind !== 'unavailable') return <AccessMessage kind={kind} returnTo={returnTo} />
    return (
      <div className="container container--narrow message-page">
        <ErrorState
          title="Не удалось проверить доступ"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void currentUser.refetch()
          }}
          retrying={currentUser.isFetching}
        />
      </div>
    )
  }
  if (!currentUser.data) {
    const signedOut = queryClient.getQueryData(signedOutTransitionKey) === true
    const state: LoginNavigationState = { returnTo, reason: signedOut ? 'signed-out' : 'required' }
    return <Navigate to="/login" replace state={state} />
  }
  if (roles && !roles.includes(currentUser.data.role))
    return <AccessMessage kind="forbidden" returnTo={returnTo} />
  return <Outlet />
}
