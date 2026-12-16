import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router'
import {
  currentUserQuery,
  currentUserQueryKey,
  getCurrentUser,
  updateCurrentUser,
  deleteCurrentUser,
} from '../entities/user/model'
import type { CurrentUser } from '../entities/user/model'
import { logout, logoutAll } from '../features/auth/model'
import {
  cancelSessionQueries,
  beginSessionTransition,
  clearAuthenticatedSession,
  resumeSessionQueries,
  loadGuestCart,
  markSignedOutTransition,
} from '../features/auth/session-cache'
import { presentProfileError, profileSchema } from '../features/profile/model'
import { DeleteAccountDialog } from '../features/profile/DeleteAccountDialog'
import type { ProfileField, ProfileValues } from '../features/profile/model'
import { ApiError } from '../shared/api'
import { Breadcrumbs, Button, EmptyState, ErrorState, Input, LoadingState } from '../shared/ui'
import './profile.css'

function sessionError(error: unknown) {
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось подтвердить выход. Проверьте соединение: состояние аккаунта будет обновлено после ответа сервера.'
  return 'Не удалось завершить сеанс. Попробуйте ещё раз.'
}

function ProfileData({ user }: { user: CurrentUser }) {
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: updateCurrentUser,
    onSuccess: (updated) => {
      queryClient.setQueryData(currentUserQueryKey, updated)
      setEditing(false)
      setSaved(true)
    },
  })
  const {
    register,
    handleSubmit,
    reset,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: { name: user.name, email: user.email },
  })

  useEffect(() => {
    reset({ name: user.name, email: user.email })
  }, [reset, user.email, user.name])

  const submit = handleSubmit(async (values) => {
    clearErrors()
    mutation.reset()
    try {
      await mutation.mutateAsync(values)
    } catch (error) {
      const presented = presentProfileError(error)
      for (const [field, message] of Object.entries(presented.fields) as [ProfileField, string][])
        setError(field, { type: 'server', message })
      if (presented.message) setError('root.server', { type: 'server', message: presented.message })
    }
  })

  if (editing)
    return (
      <section className="profile-card" aria-labelledby="profile-data-title">
        <div className="profile-card__heading">
          <h2 id="profile-data-title">Контактные данные</h2>
        </div>
        <form
          className="profile-form"
          noValidate
          onSubmit={(event) => {
            void submit(event)
          }}
        >
          <Input
            label="Имя"
            autoComplete="name"
            error={errors.name?.message}
            {...register('name')}
          />
          <Input
            label="Электронная почта"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            error={errors.email?.message}
            {...register('email')}
          />
          {errors.root?.server?.message && (
            <p className="profile-form__error" role="alert">
              {errors.root.server.message}
            </p>
          )}
          <div className="profile-form__actions">
            <Button type="submit" loading={mutation.isPending}>
              Сохранить
            </Button>
            <Button
              variant="secondary"
              disabled={mutation.isPending}
              onClick={() => {
                reset({ name: user.name, email: user.email })
                clearErrors()
                mutation.reset()
                setEditing(false)
              }}
            >
              Отмена
            </Button>
          </div>
        </form>
      </section>
    )

  return (
    <section className="profile-card" aria-labelledby="profile-data-title">
      <div className="profile-card__heading">
        <h2 id="profile-data-title">Контактные данные</h2>
        <Button
          variant="ghost"
          onClick={() => {
            setSaved(false)
            setEditing(true)
          }}
        >
          Изменить
        </Button>
      </div>
      {saved && (
        <p className="profile-form__success" role="status">
          Данные профиля обновлены.
        </p>
      )}
      <dl>
        <div>
          <dt>Имя</dt>
          <dd>{user.name}</dd>
        </div>
        <div>
          <dt>Электронная почта</dt>
          <dd>{user.email}</dd>
        </div>
      </dl>
    </section>
  )
}

export function ProfilePage() {
  const currentUser = useQuery(currentUserQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)

  const finish = async (accountDeleted = false) => {
    await cancelSessionQueries(queryClient)
    markSignedOutTransition(queryClient)
    const state = {
      returnTo: '/profile',
      reason: 'signed-out',
      ...(accountDeleted ? { accountDeleted: true } : {}),
    }
    navigate('/login', { replace: true, state })
    clearAuthenticatedSession(queryClient)
    const cartLoaded = await loadGuestCart(queryClient)
    if (!cartLoaded)
      navigate('/login', {
        replace: true,
        state: { ...state, guestCartUnavailable: true },
      })
  }
  const reconcile = async () => {
    resumeSessionQueries(queryClient)
    try {
      const user = await getCurrentUser()
      if (!user) await finish()
      else queryClient.setQueryData(currentUserQueryKey, user)
    } catch {
      void queryClient.invalidateQueries({ queryKey: currentUserQueryKey })
    }
  }
  const logoutMutation = useMutation({
    mutationFn: logout,
    onMutate: () => beginSessionTransition(queryClient),
    onSuccess: () => finish(),
    onError: reconcile,
  })
  const logoutAllMutation = useMutation({
    mutationFn: logoutAll,
    onMutate: () => beginSessionTransition(queryClient),
    onSuccess: () => finish(),
    onError: reconcile,
  })
  const deleteMutation = useMutation({
    mutationFn: deleteCurrentUser,
    gcTime: 0,
    onMutate: () => beginSessionTransition(queryClient),
    onSuccess: () => finish(true),
    onError: reconcile,
  })
  const busy = logoutMutation.isPending || logoutAllMutation.isPending || deleteMutation.isPending
  const error = logoutMutation.error ?? logoutAllMutation.error

  if (currentUser.isPending)
    return (
      <div className="container profile-page">
        <LoadingState label="Загружаем профиль…" />
      </div>
    )
  if (currentUser.isError && !currentUser.data)
    return (
      <div className="container profile-page">
        <ErrorState
          title="Не удалось загрузить профиль"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void currentUser.refetch()
          }}
          retrying={currentUser.isFetching}
        />
      </div>
    )
  if (!currentUser.data)
    return (
      <div className="container profile-page">
        <EmptyState
          title="Войдите в аккаунт"
          description="После входа здесь будут доступны данные аккаунта и управление сессиями."
          action={
            <div className="profile-page__guest-actions">
              <Link className="ui-button ui-button--primary" to="/login">
                Войти
              </Link>
              <Link className="ui-button ui-button--secondary" to="/catalog">
                Продолжить без аккаунта
              </Link>
            </div>
          }
        />
      </div>
    )

  return (
    <div className="container profile-page">
      <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: 'Профиль' }]} />
      <div className="profile-page__heading">
        <p className="eyebrow">АККАУНТ</p>
        <h1>Профиль</h1>
      </div>
      <ProfileData user={currentUser.data} />
      {currentUser.data.role === 'CUSTOMER' && (
        <section
          className="profile-card profile-orders-link"
          aria-labelledby="profile-orders-title"
        >
          <div>
            <h2 id="profile-orders-title">Заказы</h2>
            <p>Просматривайте состав, сумму и актуальное состояние своих заказов.</p>
          </div>
          <Link className="ui-button ui-button--secondary" to="/profile/orders">
            История заказов
          </Link>
        </section>
      )}
      <section className="profile-card profile-sessions" aria-labelledby="profile-sessions-title">
        <div>
          <h2 id="profile-sessions-title">Сеансы входа</h2>
          <p>Можно завершить текущий сеанс или выйти из аккаунта на всех устройствах.</p>
        </div>
        {error && (
          <p className="profile-sessions__error" role="alert">
            {sessionError(error)}
          </p>
        )}
        <div className="profile-sessions__actions">
          <Button
            variant="secondary"
            loading={logoutMutation.isPending}
            disabled={logoutAllMutation.isPending || deleteMutation.isPending}
            onClick={() => logoutMutation.mutate()}
          >
            Выйти
          </Button>
          <Button
            variant="secondary"
            loading={logoutAllMutation.isPending}
            disabled={logoutMutation.isPending || deleteMutation.isPending}
            onClick={() => logoutAllMutation.mutate()}
          >
            Выйти на всех устройствах
          </Button>
        </div>
        {busy && (
          <p className="visually-hidden" role="status">
            Завершаем сеанс…
          </p>
        )}
      </section>
      <section className="profile-card profile-deletion" aria-labelledby="profile-deletion-title">
        <h2 id="profile-deletion-title">Удаление аккаунта</h2>
        <p>
          Аккаунт нельзя будет восстановить. Новый аккаунт с той же почтой не получит доступ к
          прежним заказам.
        </p>
        <Button variant="danger" disabled={busy} onClick={() => setDeleting(true)}>
          Удалить аккаунт
        </Button>
      </section>
      {deleting && (
        <DeleteAccountDialog
          busy={deleteMutation.isPending}
          error={deleteMutation.error}
          onCancel={() => {
            if (deleteMutation.isPending) return
            deleteMutation.reset()
            setDeleting(false)
          }}
          onConfirm={(password) => deleteMutation.mutateAsync(password)}
        />
      )}
    </div>
  )
}
