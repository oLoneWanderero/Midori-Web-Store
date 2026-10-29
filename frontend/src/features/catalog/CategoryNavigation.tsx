import { useId, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { categorySearch } from './params'
import type { CategoryNode } from '../../entities/category/model'
import { categoryPath, categoryUrl } from '../../entities/category/model'
import { Button } from '../../shared/ui'

type Props = {
  nodes: CategoryNode[]
  selectedSlug: string | undefined
  onNavigate?: () => void
}

function CategoryBranch({
  node,
  selectedSlug,
  onNavigate,
  search,
}: Omit<Props, 'nodes'> & { node: CategoryNode; search: string }) {
  const childrenId = useId()
  const [expanded, setExpanded] = useState(
    () => !!selectedSlug && !!categoryPath([node], selectedSlug),
  )
  return (
    <li>
      <div className="category-navigation__row">
        <Link
          to={categoryUrl(node.slug) + search}
          aria-current={node.slug === selectedSlug ? 'page' : undefined}
          onClick={onNavigate}
        >
          {node.name}
        </Link>
        {node.children.length > 0 && (
          <Button
            className="category-navigation__toggle"
            variant="ghost"
            aria-label={`Подкатегории: ${node.name}`}
            aria-expanded={expanded}
            aria-controls={childrenId}
            title={expanded ? 'Свернуть подкатегории' : 'Развернуть подкатегории'}
            onClick={() => setExpanded(!expanded)}
          >
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <path d="m6 8 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" />
            </svg>
          </Button>
        )}
      </div>
      {node.children.length > 0 && (
        <ul id={childrenId} hidden={!expanded}>
          {node.children.map((child) => (
            <CategoryBranch
              key={child.id}
              node={child}
              selectedSlug={selectedSlug}
              search={search}
              {...(onNavigate ? { onNavigate } : {})}
            />
          ))}
        </ul>
      )}
    </li>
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
      <ul>
        {props.nodes.map((node) => (
          <CategoryBranch
            key={`${node.id}:${props.selectedSlug ?? ''}`}
            node={node}
            selectedSlug={props.selectedSlug}
            search={search}
            {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
          />
        ))}
      </ul>
    </nav>
  )
}
