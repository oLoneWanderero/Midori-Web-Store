import { Link, useLocation, useNavigate } from 'react-router'
import { readCartMergeNavigationState } from './cart-merge'

function positions(count: number) {
  const lastTwo = count % 100
  const last = count % 10
  if (lastTwo >= 11 && lastTwo <= 14) return 'позиций'
  if (last === 1) return 'позиция'
  return last >= 2 && last <= 4 ? 'позиции' : 'позиций'
}

export function CartMergeNotice() {
  const location = useLocation()
  const navigate = useNavigate()
  const summary = readCartMergeNavigationState(location.state)
  if (!summary) return null

  const dismiss = () =>
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: null,
    })

  return (
    <div className="session-notice" role="status">
      <div className="container session-notice__inner">
        <div>
          <strong>Корзина объединена с корзиной аккаунта.</strong>
          <p>
            Перенесено без изменений: {summary.mergedItemCount} {positions(summary.mergedItemCount)}
            .
            {summary.adjustedItemCount > 0 && (
              <> С изменённым количеством: {summary.adjustedItemCount}.</>
            )}
            {summary.removedItemCount > 0 && <> Не добавлено: {summary.removedItemCount}.</>}
          </p>
        </div>
        <div className="session-notice__actions">
          <Link to="/cart">Открыть корзину</Link>
          <button type="button" onClick={dismiss} aria-label="Закрыть уведомление">
            Закрыть
          </button>
        </div>
      </div>
    </div>
  )
}
