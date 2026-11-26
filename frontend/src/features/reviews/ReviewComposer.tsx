import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { currentUserQuery } from '../../entities/user/model'
import { Button, LoadingState } from '../../shared/ui'
import { readLoginNavigationState } from '../auth/navigation'
import { OwnReviewPanel } from './OwnReviewPanel'
import { useSessionScope } from '../auth/useSessionScope'
import { isReviewSessionFailure } from './session'
import { ReviewSessionMessage } from './ReviewSessionMessage'
import { useReviewUnavailable } from './availability'

export function ReviewComposer({ productId }: { productId: number }) {
  const location = useLocation()
  const currentUser = useQuery(currentUserQuery)
  const scope = useSessionScope()
  const productUnavailable = useReviewUnavailable()
  if (scope.changing || currentUser.isPending)
    return <LoadingState label="Проверяем возможность оставить отзыв…" />
  if (currentUser.isError && isReviewSessionFailure(currentUser.error))
    return <ReviewSessionMessage error={currentUser.error} />
  if (currentUser.isError)
    return (
      <div className="review-form" role="alert">
        <p>Не удалось проверить вход для отзыва.</p>
        <Button
          variant="secondary"
          onClick={() => {
            void currentUser.refetch()
          }}
          loading={currentUser.isFetching}
        >
          Проверить вход снова
        </Button>
      </div>
    )
  if (!currentUser.data) {
    const navigation = readLoginNavigationState({
      returnTo: `${location.pathname}${location.search}${location.hash}`,
      reason: 'required',
      catalogUrl: location.state?.catalogUrl,
    })
    return (
      <div className="review-form review-form--guest">
        <p>
          {productUnavailable
            ? 'Войдите, чтобы открыть свой отзыв об этом товаре.'
            : 'Войдите, чтобы поставить оценку и оставить отзыв.'}
        </p>
        <Link className="ui-button ui-button--secondary" to="/login" state={navigation}>
          Войти для отзыва
        </Link>
      </div>
    )
  }
  const user = currentUser.data
  return (
    <OwnReviewPanel
      key={`${productId}:${user.id}:${user.role}:${scope.revision}`}
      productId={productId}
      user={user}
    />
  )
}
