import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { NavLink, useSearchParams } from 'react-router'
import { Brand } from './Brand'
import { Icon } from './Icon'
import { Button, Drawer } from '../../shared/ui'
import { SearchForm } from '../../features/catalog/SearchForm'
import { CartLink } from '../../features/cart/CartLink'
import { currentUserQuery } from '../../entities/user/model'

export function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false)
  const [search] = useSearchParams()
  const query = search.get('q') ?? ''
  const desktopNavigationRef = useRef<HTMLAnchorElement>(null)
  const currentUser = useQuery(currentUserQuery)
  const authenticatedUser = currentUser.isError ? undefined : currentUser.data
  const profileUrl = authenticatedUser ? '/profile' : '/login'
  const staffAccess = authenticatedUser?.role === 'STAFF' || authenticatedUser?.role === 'ADMIN'
  const adminAccess = authenticatedUser?.role === 'ADMIN'

  useEffect(() => {
    if (!menuOpen) return
    const closeOnDesktop = () => {
      if (window.innerWidth >= 1024) setMenuOpen(false)
    }
    window.addEventListener('resize', closeOnDesktop)
    return () => {
      window.removeEventListener('resize', closeOnDesktop)
    }
  }, [menuOpen])

  return (
    <header className="site-header">
      <div className="container header-main">
        <Brand />
        <NavLink className="ui-button ui-button--primary catalog-trigger" to="/catalog">
          <Icon name="grid" />
          <span>Каталог</span>
        </NavLink>
        <SearchForm key={query} initialQuery={query} />
        <div className="header-actions">
          <NavLink className="header-action profile-action" to={profileUrl}>
            <Icon name="user" />
            <span>Профиль</span>
          </NavLink>
          <CartLink className="header-action" leading={<Icon name="bag" />} />
          <Button
            variant="ghost"
            className="menu-trigger icon-button"
            aria-label="Открыть меню"
            aria-expanded={menuOpen}
            aria-controls="mobile-navigation"
            onClick={() => setMenuOpen(true)}
          >
            <Icon name="menu" />
          </Button>
        </div>
      </div>
      <div className="header-nav">
        <nav className="container header-nav__inner" aria-label="Основная навигация">
          <NavLink ref={desktopNavigationRef} to="/" end>
            Главная
          </NavLink>
          <NavLink to="/pickup">Как получить заказ</NavLink>
          {staffAccess && <NavLink to="/staff">Сотрудникам</NavLink>}
          {adminAccess && <NavLink to="/admin">Администрирование</NavLink>}
        </nav>
      </div>
      <Drawer
        id="mobile-navigation"
        title="Меню"
        open={menuOpen}
        onOpenChange={setMenuOpen}
        fallbackFocusRef={desktopNavigationRef}
      >
        <nav className="mobile-menu__nav" aria-label="Мобильная навигация">
          <NavLink to="/" end onClick={() => setMenuOpen(false)}>
            Главная <Icon name="arrow" />
          </NavLink>
          <NavLink to="/catalog" onClick={() => setMenuOpen(false)}>
            Каталог <Icon name="arrow" />
          </NavLink>
          <NavLink to="/pickup" onClick={() => setMenuOpen(false)}>
            Как получить заказ <Icon name="arrow" />
          </NavLink>
          {staffAccess && (
            <NavLink to="/staff" onClick={() => setMenuOpen(false)}>
              Сотрудникам <Icon name="arrow" />
            </NavLink>
          )}
          {adminAccess && (
            <NavLink to="/admin" onClick={() => setMenuOpen(false)}>
              Администрирование <Icon name="arrow" />
            </NavLink>
          )}
          <NavLink to={profileUrl} onClick={() => setMenuOpen(false)}>
            Профиль <Icon name="arrow" />
          </NavLink>
          <CartLink trailing={<Icon name="arrow" />} onClick={() => setMenuOpen(false)} />
        </nav>
      </Drawer>
    </header>
  )
}
