import { useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { readCatalogParams, writeCatalogParams } from './params'

export function SearchForm({ initialQuery }: { initialQuery: string }) {
  const [value, setValue] = useState(initialQuery)
  const [search] = useSearchParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  return (
    <form
      className="header-search"
      role="search"
      aria-label="Поиск по товарам"
      onSubmit={(event) => {
        event.preventDefault()
        const inCatalog = pathname === '/catalog' || pathname.startsWith('/catalog/')
        const params = readCatalogParams(inCatalog ? search : new URLSearchParams())
        const query = writeCatalogParams({ ...params, q: value.trim(), page: 1 }).toString()
        void navigate({
          pathname: inCatalog ? pathname : '/catalog',
          search: query ? `?${query}` : '',
        })
      }}
    >
      <label className="visually-hidden" htmlFor="site-search">
        Поиск по товарам
      </label>
      <input
        id="site-search"
        type="search"
        placeholder="Поиск по товарам"
        maxLength={120}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <button type="submit" className="search-submit" aria-label="Найти товары">
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0" />
        </svg>
      </button>
    </form>
  )
}
