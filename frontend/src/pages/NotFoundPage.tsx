import { Link } from 'react-router'

export function NotFoundPage() {
  return (
    <div className="container container--narrow message-page">
      <p className="eyebrow">404</p>
      <h1>Страница не найдена</h1>
      <p className="intro">Проверьте адрес или вернитесь на главную страницу.</p>
      <Link className="action-link" to="/">
        На главную
      </Link>
    </div>
  )
}
