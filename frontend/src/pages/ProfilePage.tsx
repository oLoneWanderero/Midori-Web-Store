import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { currentUserQuery, currentUserQueryKey, getCurrentUser } from '../entities/user/model'
import { logout, logoutAll } from '../features/auth/model'
import { cancelSessionQueries, clearAuthenticatedSession, loadGuestCart, markSignedOutTransition } from '../features/auth/session-cache'
import { ApiError } from '../shared/api'
import { Breadcrumbs, Button, EmptyState, ErrorState, LoadingState } from '../shared/ui'
import './profile.css'

function sessionError(error: unknown) {
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR') return 'Не удалось подтвердить выход. Проверьте соединение: состояние аккаунта будет обновлено после ответа сервера.'
  return 'Не удалось завершить сеанс. Попробуйте ещё раз.'
}

export function ProfilePage() {
  const currentUser = useQuery(currentUserQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const finish = async () => {
    await cancelSessionQueries(queryClient)
    markSignedOutTransition(queryClient)
    navigate('/login', { replace: true, state: { returnTo: '/profile', reason: 'signed-out' } })
    clearAuthenticatedSession(queryClient)
    const cartLoaded = await loadGuestCart(queryClient)
    if (!cartLoaded) navigate('/login', { replace: true, state: { returnTo: '/profile', reason: 'signed-out', guestCartUnavailable: true } })
  }
  const reconcile = async () => {
    try {
      const user = await getCurrentUser()
      if (!user) await finish()
      else queryClient.setQueryData(currentUserQueryKey, user)
    } catch {
      void queryClient.invalidateQueries({ queryKey: currentUserQueryKey })
    }
  }
  const logoutMutation = useMutation({ mutationFn: logout, onSuccess: finish, onError: reconcile })
  const logoutAllMutation = useMutation({ mutationFn: logoutAll, onSuccess: finish, onError: reconcile })
  const busy = logoutMutation.isPending || logoutAllMutation.isPending
  const error = logoutMutation.error ?? logoutAllMutation.error

  if (currentUser.isPending) return <div className="container profile-page"><LoadingState label="Загружаем профиль…" /></div>
  if (currentUser.isError && !currentUser.data) return <div className="container profile-page"><ErrorState title="Не удалось загрузить профиль" description="Проверьте соединение и попробуйте ещё раз." onRetry={() => { void currentUser.refetch() }} retrying={currentUser.isFetching} /></div>
  if (!currentUser.data) return <div className="container profile-page"><EmptyState title="Войдите в аккаунт" description="После входа здесь будут доступны данные аккаунта и управление сессиями." action={<div className="profile-page__guest-actions"><Link className="ui-button ui-button--primary" to="/login">Войти</Link><Link className="ui-button ui-button--secondary" to="/catalog">Продолжить без аккаунта</Link></div>} /></div>

  return <div className="container profile-page">
    <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: 'Профиль' }]} />
    <div className="profile-page__heading"><p className="eyebrow">АККАУНТ</p><h1>Профиль</h1></div>
    <section className="profile-card" aria-labelledby="profile-data-title">
      <h2 id="profile-data-title">Данные аккаунта</h2>
      <dl><div><dt>Имя</dt><dd>{currentUser.data.name}</dd></div><div><dt>Электронная почта</dt><dd>{currentUser.data.email}</dd></div></dl>
    </section>
    <section className="profile-card profile-sessions" aria-labelledby="profile-sessions-title">
      <div><h2 id="profile-sessions-title">Сеансы входа</h2><p>Можно завершить текущий сеанс или выйти из аккаунта на всех устройствах.</p></div>
      {error && <p className="profile-sessions__error" role="alert">{sessionError(error)}</p>}
      <div className="profile-sessions__actions">
        <Button variant="secondary" loading={logoutMutation.isPending} disabled={logoutAllMutation.isPending} onClick={() => logoutMutation.mutate()}>Выйти</Button>
        <Button variant="secondary" loading={logoutAllMutation.isPending} disabled={logoutMutation.isPending} onClick={() => logoutAllMutation.mutate()}>Выйти на всех устройствах</Button>
      </div>
      {busy && <p className="visually-hidden" role="status">Завершаем сеанс…</p>}
    </section>
  </div>
}
