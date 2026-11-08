import { Link, useLocation } from 'react-router'
import { EmailRequestForm } from '../features/auth/EmailRequestForm'
import './auth.css'

export function ForgotPasswordPage() {
  const location = useLocation()
  const initialEmail =
    location.state && typeof location.state.email === 'string'
      ? location.state.email.slice(0, 254)
      : ''
  return (
    <div className="container auth-page">
      <section className="auth-card" aria-labelledby="forgot-password-title">
        <div className="auth-card__heading">
          <h1 id="forgot-password-title">Восстановление пароля</h1>
          <p>Укажите почту аккаунта. Мы отправим одноразовую ссылку для установки нового пароля.</p>
        </div>
        <EmailRequestForm kind="password-reset" initialEmail={initialEmail} />
        <p className="auth-card__switch">
          <Link to="/login">Вернуться ко входу</Link>
        </p>
      </section>
    </div>
  )
}
