import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useParams, useSearchParams } from 'react-router'
import { categoriesQuery } from '../entities/category/api'
import { categoryPath, categoryUrl } from '../entities/category/model'
import { CategoryNavigation } from '../features/catalog/CategoryNavigation'
import { Breadcrumbs, Button, Drawer, EmptyState, ErrorState, LoadingState } from '../shared/ui'
import './catalog.css'
import { CatalogResults } from '../features/catalog/CatalogResults'
import { categorySearch } from '../features/catalog/params'

export function CatalogPage() {
  const { categorySlug } = useParams()
  const [search] = useSearchParams()
  const categorySuffix = categorySearch(search)
  const categories = useQuery(categoriesQuery())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const roots = categories.data ?? []
  const path = categorySlug ? categoryPath(roots, categorySlug) : []
  const selected = path?.at(-1)
  const missing = categories.isSuccess && !!categorySlug && !selected
  const heading = missing ? 'Категория не найдена' : (selected?.name ?? 'Каталог')
  const cards = selected?.children ?? roots

  useEffect(() => {
    if (!drawerOpen) return
    const closeOnDesktop = () => {
      if (window.innerWidth >= 1024) setDrawerOpen(false)
    }
    window.addEventListener('resize', closeOnDesktop)
    return () => window.removeEventListener('resize', closeOnDesktop)
  }, [drawerOpen])

  const crumbs = [
    { label: 'Главная', to: '/' },
    { label: 'Каталог', ...(categorySlug ? { to: '/catalog' + categorySuffix } : {}) },
    ...(path ?? []).map((node, index) => ({
      label: node.name,
      ...(index < (path?.length ?? 0) - 1 ? { to: categoryUrl(node.slug) + categorySuffix } : {}),
    })),
    ...(missing ? [{ label: 'Категория не найдена' }] : []),
  ]

  return (
    <div className="container catalog-page">
      <Breadcrumbs items={crumbs} />
      <div className="catalog-heading">
        <div>
          <p className="eyebrow">MIDORI · АЗИАТСКИЕ ТОВАРЫ</p>
          <h1 ref={headingRef} tabIndex={-1}>
            {heading}
          </h1>
          {!categorySlug && <p className="intro">Для себя, для дома, для маленьких открытий.</p>}
          {selected?.description && <p className="intro">{selected.description}</p>}
        </div>
        {categories.isSuccess && roots.length > 0 && (
          <Button
            className="catalog-sections-trigger"
            variant="secondary"
            onClick={() => setDrawerOpen(true)}
            aria-expanded={drawerOpen}
            aria-controls="catalog-categories"
          >
            Категории
          </Button>
        )}
      </div>
      {categories.isPending ? (
        <LoadingState label="Загружаем категории…" />
      ) : categories.isError ? (
        <ErrorState
          title="Не удалось загрузить каталог"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void categories.refetch()
          }}
          retrying={categories.isFetching}
        />
      ) : (
        <div className="catalog-layout">
          {roots.length > 0 && (
            <aside className="catalog-sidebar">
              <h2>Разделы</h2>
              <CategoryNavigation nodes={roots} selectedSlug={categorySlug} />
            </aside>
          )}
          <div className="catalog-content">
            {missing ? (
              <EmptyState
                title="Такого раздела нет"
                description="Выберите другой раздел или вернитесь в каталог."
                action={
                  <Link className="ui-button ui-button--secondary" to="/catalog">
                    Все разделы
                  </Link>
                }
              />
            ) : roots.length === 0 ? (
              <EmptyState title="В каталоге нет разделов" description="Список категорий пуст." />
            ) : cards.length > 0 ? (
              <details className="catalog-sections" open={search.size === 0}>
                <summary>
                  <h2 className="catalog-content__title">
                    {selected ? 'Подкатегории' : 'Все разделы'}
                  </h2>
                </summary>
                <ul className="category-cards">
                  {cards.map((node) => (
                    <li key={node.id}>
                      <Link className="category-card" to={categoryUrl(node.slug) + categorySuffix}>
                        <span className="category-card__top">
                          <span>{node.name}</span>
                          <span aria-hidden="true">↗</span>
                        </span>
                        {node.description && (
                          <span className="category-card__description">{node.description}</span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {!missing && roots.length > 0 && <CatalogResults categorySlug={categorySlug} />}
          </div>
        </div>
      )}
      <Drawer
        id="catalog-categories"
        title="Категории"
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        fallbackFocusRef={headingRef}
      >
        <CategoryNavigation
          nodes={roots}
          selectedSlug={categorySlug}
          onNavigate={() => setDrawerOpen(false)}
        />
      </Drawer>
    </div>
  )
}
