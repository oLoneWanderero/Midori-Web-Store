import { Link, useSearchParams } from 'react-router'
import { categorySearch } from './params'
import type { CategoryNode } from '../../entities/category/model'
import { categoryUrl } from '../../entities/category/model'

type Props = {
  nodes: CategoryNode[]
  selectedSlug: string | undefined
  onNavigate?: () => void
  search?: string
}

function CategoryList({ nodes, selectedSlug, onNavigate, search = '' }: Props) {
  return (
    <ul>
      {nodes.map((node) => (
        <li key={node.id}>
          <Link
            to={categoryUrl(node.slug) + search}
            aria-current={node.slug === selectedSlug ? 'page' : undefined}
            onClick={onNavigate}
          >
            {node.name}
          </Link>
          {node.children.length > 0 && (
            <CategoryList
              nodes={node.children}
              selectedSlug={selectedSlug}
              search={search}
              {...(onNavigate ? { onNavigate } : {})}
            />
          )}
        </li>
      ))}
    </ul>
  )
}

export function CategoryNavigation(props: Props) {
  const [params] = useSearchParams()
  const search = categorySearch(params)
  return (
    <nav className="category-navigation" aria-label="Категории каталога">
      <Link
        className="category-navigation__all"
        to={'/catalog' + search}
        aria-current={!props.selectedSlug ? 'page' : undefined}
        onClick={props.onNavigate}
      >
        Все разделы
      </Link>
      <CategoryList {...props} search={search} />
    </nav>
  )
}
