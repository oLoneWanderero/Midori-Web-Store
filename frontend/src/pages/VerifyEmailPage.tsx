import { useMutation } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { EmailRequestForm } from '../features/auth/EmailRequestForm'
import { confirmEmail, useEmailToken } from '../features/auth/email-actions'
import { presentAuthError } from '../features/auth/model'
import { Button } from '../shared/ui'
import './auth.css'

export function VerifyEmailPage() {
  const token = useEmailToken()
  const location = useLocation()
  const initialEmail =
    location.state && typeof location.state.email === 'string'
      ? location.state.email.slice(0, 254)
      : ''
  const mutation = useMutation({ mutationFn: () => confirmEmail(token!) })
  return (
    <div className="container auth-page">
      <section className="auth-card" aria-labelledby="verify-email-title">
        <div className="auth-card__heading">
          <h1 id="verify-email-title">
            {mutation.isSuccess ? 'Почта подтверждена' : 'Подтверждение почты'}
          </h1>
          <p>
            {mutation.isSuccess
              ? 'Аккаунт создан. Теперь можно войти с указанной почтой и паролем.'
              : 'Откройте ссылку из письма и подтвердите регистрацию. Повторное письмо отправляется только для незавершённой регистрации.'}
          </p>
        </div>
        {token && !mutation.isSuccess && (
          <div className="auth-form auth-email-confirmation">
            {mutation.isError && (
              <p className="auth-form__error" role="alert">
                {presentAuthError(mutation.error).message}
              </p>
            )}
            <Button loading={mutation.isPending} onClick={() => mutation.mutate()}>
              Подтвердить почту
            </Button>
          </div>
        )}
        {!mutation.isSuccess && (!token || mutation.isError) && (
          <EmailRequestForm kind="email-verification" initialEmail={initialEmail} />
        )}
        <p className="auth-card__switch">
          <Link to="/login">Перейти ко входу</Link>
        </p>
        {!mutation.isSuccess && (
          <p className="auth-card__guest">
            Если аккаунт уже создан, письмо подтверждения не отправляется. Можно{' '}
            <Link to="/forgot-password" state={{ email: initialEmail }}>
              восстановить пароль
            </Link>
            . Если ссылка устарела, можно <Link to="/register">зарегистрироваться заново</Link>.
          </p>
        )}
      </section>
    </div>
  )
}
