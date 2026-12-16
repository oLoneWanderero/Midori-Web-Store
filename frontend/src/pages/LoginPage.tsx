import { useLayoutEffect, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { currentUserQuery, currentUserQueryKey } from '../entities/user/model'
import { applyAuthError } from '../features/auth/AuthFormError'
import { login, loginSchema } from '../features/auth/model'
import type { LoginValues } from '../features/auth/model'
import { readLoginNavigationState } from '../features/auth/navigation'
import {
  applyAuthenticatedSession,
  beginSessionTransition,
  clearSignedOutTransition,
  resumeSessionQueries,
} from '../features/auth/session-cache'
import { Button, Input, LoadingState } from '../shared/ui'
import './auth.css'

export function LoginPage() {
  const currentUser = useQuery(currentUserQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const navigation = readLoginNavigationState(location.state)
  const registrationNavigation =
    navigation.reason === 'signed-out' ? { returnTo: navigation.returnTo } : navigation
  const mutation = useMutation({ mutationFn: login })
  const [submittedLogin, setSubmittedLogin] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    reset,
    formState: { errors },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  })

  const submit = handleSubmit(async (values) => {
    clearErrors('root')
    mutation.reset()
    try {
      await beginSessionTransition(queryClient)
      const result = await mutation.mutateAsync(values)
      reset()
      setSubmittedLogin(true)
      applyAuthenticatedSession(queryClient, result.user, result.cart)
      navigate(navigation.returnTo, {
        replace: true,
        state:
          navigation.catalogUrl || result.cartMerge
            ? {
                ...(navigation.catalogUrl ? { catalogUrl: navigation.catalogUrl } : {}),
                ...(result.cartMerge ? { cartMerge: result.cartMerge } : {}),
              }
            : null,
      })
    } catch (error) {
      resumeSessionQueries(queryClient)
      void queryClient.invalidateQueries({ queryKey: currentUserQueryKey })
      applyAuthError(error, setError, ['email', 'password'])
    }
  })

  useLayoutEffect(() => {
    if (navigation.reason === 'signed-out') {
      queryClient.setQueryData(currentUserQueryKey, null)
      clearSignedOutTransition(queryClient)
    }
  }, [navigation.reason, queryClient])

  if (currentUser.isPending && navigation.reason !== 'signed-out')
    return (
      <div className="container auth-page">
        <LoadingState label="Проверяем сеанс…" />
      </div>
    )
  if (
    currentUser.data &&
    !currentUser.isError &&
    navigation.reason !== 'signed-out' &&
    !submittedLogin
  )
    return (
      <Navigate
        to={navigation.returnTo}
        replace
        state={navigation.catalogUrl ? { catalogUrl: navigation.catalogUrl } : null}
      />
    )

  return (
    <div className="container auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <div className="auth-card__heading">
          <p className="eyebrow">АККАУНТ</p>
          <h1 id="login-title">Вход</h1>
          <p>Введите данные аккаунта.</p>
        </div>
        {navigation.reason === 'required' && (
          <p className="auth-card__notice" role="status">
            Войдите, чтобы открыть эту страницу.
          </p>
        )}
        {navigation.reason === 'expired' && (
          <p className="auth-card__notice" role="status">
            Сеанс завершен. Войдите снова, чтобы продолжить.
          </p>
        )}
        {navigation.reason === 'signed-out' && (
          <p className="auth-card__notice" role="status">
            {navigation.accountDeleted
              ? 'Аккаунт удалён. Все сеансы входа завершены.'
              : 'Вы вышли из аккаунта.'}
          </p>
        )}
        {navigation.guestCartUnavailable && (
          <p className="auth-card__notice auth-card__notice--warning" role="alert">
            Не удалось обновить гостевую корзину. <Link to="/cart">Откройте корзину</Link>, чтобы
            повторить загрузку.
          </p>
        )}
        <form
          className="auth-form"
          noValidate
          onSubmit={(event) => {
            void submit(event)
          }}
        >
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
          <Input
            label="Пароль"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            error={errors.password?.message}
            {...register('password')}
          />
          <label className="auth-form__show-password">
            <input
              type="checkbox"
              checked={showPassword}
              onChange={(event) => setShowPassword(event.target.checked)}
            />
            Показать пароль
          </label>
          {errors.root?.server?.message && (
            <p className="auth-form__error" role="alert">
              {errors.root.server.message}
            </p>
          )}
          <Button className="auth-form__submit" type="submit" loading={mutation.isPending}>
            Войти
          </Button>
        </form>
        <p className="auth-card__switch">
          <Link to="/forgot-password">Забыли пароль?</Link>
        </p>
        <p className="auth-card__switch">
          Нет аккаунта?{' '}
          <Link to="/register" state={registrationNavigation}>
            Зарегистрироваться
          </Link>
        </p>
        <p className="auth-card__guest">
          Регистрация не обязательна для оформления заказа.{' '}
          <Link to="/catalog">Продолжить без аккаунта</Link>
        </p>
      </section>
    </div>
  )
}
