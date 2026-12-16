import { useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Link, Navigate, useLocation } from 'react-router'
import { currentUserQuery } from '../entities/user/model'
import { applyAuthError } from '../features/auth/AuthFormError'
import { register as registerAccount, registerSchema } from '../features/auth/model'
import type { RegisterValues } from '../features/auth/model'
import { readLoginNavigationState } from '../features/auth/navigation'
import { legalDocuments } from '../features/legal/documents'
import { Button, Input, LoadingState } from '../shared/ui'
import './auth.css'

export function RegisterPage() {
  const currentUser = useQuery(currentUserQuery)
  const location = useLocation()
  const navigation = readLoginNavigationState(location.state)
  const mutation = useMutation({ mutationFn: registerAccount })
  const [showPassword, setShowPassword] = useState(false)
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      name: '',
      email: '',
      password: '',
      passwordConfirm: '',
      documents_accepted: false,
    },
  })

  const submit = handleSubmit(async (values) => {
    clearErrors('root')
    mutation.reset()
    try {
      await mutation.mutateAsync(values)
    } catch (error) {
      applyAuthError(error, setError, ['name', 'email', 'password', 'documents_accepted'])
    }
  })

  if (currentUser.isPending)
    return (
      <div className="container auth-page">
        <LoadingState label="Проверяем сеанс…" />
      </div>
    )
  if (currentUser.data && !currentUser.isError)
    return (
      <Navigate
        to={navigation.returnTo}
        replace
        state={navigation.catalogUrl ? { catalogUrl: navigation.catalogUrl } : null}
      />
    )

  if (mutation.isSuccess) {
    return (
      <div className="container auth-page">
        <section className="auth-card auth-card--success" aria-labelledby="register-success-title">
          <p className="eyebrow">АККАУНТ</p>
          <h1 id="register-success-title">Подтверждение регистрации</h1>
          <p>
            Если эта почта ещё не зарегистрирована, мы отправили письмо со ссылкой для
            подтверждения. Откройте ссылку, чтобы завершить регистрацию. Проверьте также папку
            «Спам».
          </p>
          <Link
            className="ui-button ui-button--primary auth-card__action"
            to="/verify-email"
            state={{ email: mutation.variables?.email }}
          >
            Письмо не пришло
          </Link>
          <p className="auth-card__switch">
            Уже есть аккаунт?{' '}
            <Link to="/login" state={navigation}>
              Войти
            </Link>{' '}
            или{' '}
            <Link to="/forgot-password" state={{ email: mutation.variables?.email }}>
              восстановить пароль
            </Link>
            .
          </p>
        </section>
      </div>
    )
  }

  return (
    <div className="container auth-page">
      <section className="auth-card" aria-labelledby="register-title">
        <div className="auth-card__heading">
          <p className="eyebrow">АККАУНТ</p>
          <h1 id="register-title">Регистрация</h1>
          <p>Создайте аккаунт для доступа к профилю и истории заказов.</p>
        </div>
        <form
          className="auth-form"
          noValidate
          onSubmit={(event) => {
            void submit(event)
          }}
        >
          <Input
            label="Имя"
            type="text"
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
          <Input
            label="Пароль"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            hint="Не менее 8 символов."
            error={errors.password?.message}
            {...register('password')}
          />
          <Input
            label="Повторите пароль"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            error={errors.passwordConfirm?.message}
            {...register('passwordConfirm')}
          />
          <label className="auth-form__show-password">
            <input
              type="checkbox"
              checked={showPassword}
              onChange={(event) => setShowPassword(event.target.checked)}
            />
            Показать пароль
          </label>
          <div className="auth-form__documents">
            <p>Перед регистрацией прочитайте документы магазина.</p>
            <ul>
              {Object.values(legalDocuments).map(({ path, title }) => (
                <li key={path}>
                  <Link to={path} target="_blank" rel="noopener noreferrer">
                    {title}
                  </Link>
                </li>
              ))}
            </ul>
            <label className="auth-form__documents-check">
              <input
                type="checkbox"
                required
                aria-invalid={errors.documents_accepted ? true : undefined}
                aria-describedby={
                  errors.documents_accepted ? 'register-documents-error' : undefined
                }
                {...register('documents_accepted')}
              />
              Принимаю пользовательское соглашение и подтверждаю ознакомление с политикой
              конфиденциальности.
            </label>
            {errors.documents_accepted?.message && (
              <p id="register-documents-error" className="auth-form__error" role="alert">
                {errors.documents_accepted.message}
              </p>
            )}
          </div>
          {errors.root?.server?.message && (
            <p className="auth-form__error" role="alert">
              {errors.root.server.message}
            </p>
          )}
          <Button className="auth-form__submit" type="submit" loading={mutation.isPending}>
            Создать аккаунт
          </Button>
        </form>
        <p className="auth-card__switch">
          Уже есть аккаунт?{' '}
          <Link to="/login" state={navigation}>
            Войти
          </Link>
        </p>
        <p className="auth-card__guest">
          Заказ можно оформить без регистрации. <Link to="/catalog">Перейти в каталог</Link>
        </p>
      </section>
    </div>
  )
}
