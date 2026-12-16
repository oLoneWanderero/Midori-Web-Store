import { useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { applyAuthError } from '../features/auth/AuthFormError'
import { resetPassword, useEmailToken } from '../features/auth/email-actions'
import { resetPasswordSchema } from '../features/auth/model'
import type { ResetPasswordValues } from '../features/auth/model'
import {
  beginSessionTransition,
  clearAuthenticatedSession,
  loadGuestCart,
  resumeSessionQueries,
} from '../features/auth/session-cache'
import { Button, Input } from '../shared/ui'
import './auth.css'

export function ResetPasswordPage() {
  const token = useEmailToken()
  const queryClient = useQueryClient()
  const [showPassword, setShowPassword] = useState(false)
  const mutation = useMutation({
    mutationFn: (values: ResetPasswordValues) => resetPassword(token!, values.password),
  })
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    reset,
    formState: { errors },
  } = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: '', passwordConfirm: '' },
  })
  const submit = handleSubmit(async (values) => {
    clearErrors('root')
    mutation.reset()
    try {
      await beginSessionTransition(queryClient)
      await mutation.mutateAsync(values)
      reset()
      clearAuthenticatedSession(queryClient)
      await loadGuestCart(queryClient)
    } catch (error) {
      resumeSessionQueries(queryClient)
      applyAuthError(error, setError, ['password'])
    }
  })
  return (
    <div className="container auth-page">
      <section className="auth-card" aria-labelledby="reset-password-title">
        <div className="auth-card__heading">
          <h1 id="reset-password-title">
            {mutation.isSuccess ? 'Пароль изменён' : 'Новый пароль'}
          </h1>
          <p>
            {mutation.isSuccess
              ? 'Сеансы на всех устройствах завершены. Войдите с новым паролем.'
              : 'Установите новый пароль для аккаунта.'}
          </p>
        </div>
        {!token ? (
          <p className="auth-form__error" role="alert">
            Откройте действующую ссылку из письма для восстановления пароля.
          </p>
        ) : (
          !mutation.isSuccess && (
            <form
              className="auth-form"
              noValidate
              onSubmit={(event) => {
                void submit(event)
              }}
            >
              <Input
                label="Новый пароль"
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
              {errors.root?.server?.message && (
                <p className="auth-form__error" role="alert">
                  {errors.root.server.message}
                </p>
              )}
              <Button className="auth-form__submit" type="submit" loading={mutation.isPending}>
                Сохранить пароль
              </Button>
            </form>
          )
        )}
        {!mutation.isSuccess && (
          <p className="auth-card__switch">
            <Link to="/forgot-password">Запросить новую ссылку</Link>
          </p>
        )}
        <p className="auth-card__switch">
          <Link to="/login">Перейти ко входу</Link>
        </p>
      </section>
    </div>
  )
}
