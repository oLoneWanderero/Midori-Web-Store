import { useQuery } from '@tanstack/react-query'
import type { MouseEventHandler, ReactNode } from 'react'
import { NavLink } from 'react-router'
import { cartQuery } from '../../entities/cart/model'

type CartLinkProps = {
  className?: string
  leading?: ReactNode
  trailing?: ReactNode
  onClick?: MouseEventHandler<HTMLAnchorElement>
}

function countLabel(count: number) {
  const lastTwo = count % 100
  const last = count % 10
  const noun =
    lastTwo >= 11 && lastTwo <= 14
      ? 'товаров'
      : last === 1
        ? 'товар'
        : last >= 2 && last <= 4
          ? 'товара'
          : 'товаров'
  return `${count} ${noun}`
}

export function CartLink({ className = '', leading, trailing, onClick }: CartLinkProps) {
  const cart = useQuery(cartQuery)
  const count = cart.data?.total_quantity ?? 0
  const label = count > 0 ? `Корзина, ${countLabel(count)}` : 'Корзина'

  return (
    <NavLink className={className} to="/cart" aria-label={label} onClick={onClick}>
      {leading}
      <span className="cart-link__label">
        Корзина
        {count > 0 && (
          <span className="cart-count" aria-hidden="true">
            {count}
          </span>
        )}
      </span>
      {trailing}
    </NavLink>
  )
}
