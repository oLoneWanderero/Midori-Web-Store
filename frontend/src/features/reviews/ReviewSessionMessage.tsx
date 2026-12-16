import { Link, useLocation } from 'react-router'
import { ApiError } from '../../shared/api/errors'
import { readLoginNavigationState } from '../auth/navigation'

export function ReviewSessionMessage({ error }: { error: unknown }) {
  const location = useLocation()
  const blocked =
    error instanceof ApiError && (error.code === 'ACCOUNT_BLOCKED' || error.code === 'USER_BLOCKED')
  const state = readLoginNavigationState({
    returnTo: `${location.pathname}${location.search}${location.hash}`,
    reason: 'expired',
    catalogUrl: location.state?.catalogUrl,
  })
  return (
    <div className="review-form" role="alert">
      <p>
        {blocked
          ? 'Доступ к аккаунту ограничен. Обратитесь в магазин.'
          : 'Сеанс завершён. Войдите снова, чтобы управлять своим отзывом.'}
      </p>
      {!blocked && (
        <Link className="ui-button ui-button--secondary" to="/login" state={state}>
          Войти снова
        </Link>
      )}
    </div>
  )
}
