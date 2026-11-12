import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { currentUserQuery } from '../../entities/user/model'
import { Button, LoadingState } from '../../shared/ui'
import type { LoginNavigationState } from '../auth/navigation'
import { OwnReviewPanel } from './OwnReviewPanel'

export function ReviewComposer({ productId }: { productId: number }) {
  const location = useLocation()
  const currentUser = useQuery(currentUserQuery)
  if (currentUser.isPending) return <LoadingState label="Проверяем возможность оставить отзыв…" />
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
    const navigation: LoginNavigationState = {
      returnTo: `${location.pathname}${location.search}${location.hash}`,
      reason: 'required',
    }
    return (
      <div className="review-form review-form--guest">
        <p>Войдите, чтобы поставить оценку и оставить отзыв.</p>
        <Link className="ui-button ui-button--secondary" to="/login" state={navigation}>
          Войти для отзыва
        </Link>
      </div>
    )
  }
  const user = currentUser.data
  return (
    <OwnReviewPanel
      key={`${productId}:${user.id}:${user.role}`}
      productId={productId}
      user={user}
    />
  )
}
