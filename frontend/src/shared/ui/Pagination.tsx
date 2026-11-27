import type { ReactNode } from 'react'
import { Link } from 'react-router'

type PagePosition = {
  label: string
  page: number
  className?: string | undefined
}

export function Pagination({
  label,
  page,
  totalPages,
  className = '',
  previous,
  next,
}: PagePosition & {
  totalPages?: number | undefined
  previous?: ReactNode
  next?: ReactNode
}) {
  return (
    <nav className={`ui-pagination ${className}`} aria-label={label}>
      {previous && <div className="ui-pagination__previous">{previous}</div>}
      <span className="ui-pagination__page" aria-current="page">
        Страница {page}
        {totalPages !== undefined && ` из ${totalPages}`}
      </span>
      {next && <div className="ui-pagination__next">{next}</div>}
    </nav>
  )
}

function PaginationLink({
  to,
  textLink,
  children,
}: {
  to: string | undefined
  textLink: boolean
  children: string
}) {
  const className = textLink ? 'ui-pagination__text-link' : 'ui-button ui-button--secondary'
  if (to === undefined)
    return (
      <span className={`${className} ui-pagination__placeholder`} aria-hidden="true">
        {children}
      </span>
    )
  return (
    <Link to={to} className={className}>
      {children}
    </Link>
  )
}

export function PaginationLinks({
  label,
  page,
  totalPages,
  pageUrl,
  showTotal = false,
  textLinks = false,
  className,
}: PagePosition & {
  totalPages: number
  pageUrl: (page: number) => string
  showTotal?: boolean
  textLinks?: boolean
}) {
  const hasPrevious = page > 1
  const hasNext = page < totalPages
  const hasLinks = hasPrevious || hasNext

  return (
    <Pagination
      label={label}
      page={page}
      totalPages={showTotal ? totalPages : undefined}
      className={className}
      previous={
        hasLinks && (
          <PaginationLink to={hasPrevious ? pageUrl(page - 1) : undefined} textLink={textLinks}>
            {textLinks ? '← Предыдущая' : 'Предыдущая'}
          </PaginationLink>
        )
      }
      next={
        hasLinks && (
          <PaginationLink to={hasNext ? pageUrl(page + 1) : undefined} textLink={textLinks}>
            {textLinks ? 'Следующая →' : 'Следующая'}
          </PaginationLink>
        )
      }
    />
  )
}
