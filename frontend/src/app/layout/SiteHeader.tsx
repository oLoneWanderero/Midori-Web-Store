import { useEffect, useRef, useState } from 'react'
import { NavLink } from 'react-router'
import { Brand } from './Brand'
import { Icon } from './Icon'
import { Button, Drawer } from '../../shared/ui'

export function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false)
  const desktopNavigationRef = useRef<HTMLAnchorElement>(null)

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
        <Button className="catalog-trigger" disabled><Icon name="grid" /><span>Каталог</span></Button>
        <div className="header-search" role="search" aria-label="Поиск по товарам">
          <Icon name="search" />
          <label className="visually-hidden" htmlFor="site-search">Поиск по товарам</label>
          <input id="site-search" type="search" placeholder="Поиск по товарам" disabled />
        </div>
        <div className="header-actions">
          <Button variant="ghost" className="header-action profile-action" disabled><Icon name="user" /><span>Профиль</span></Button>
          <Button variant="ghost" className="header-action" disabled><Icon name="bag" /><span>Корзина</span></Button>
          <Button variant="ghost" className="menu-trigger icon-button" aria-label="Открыть меню" aria-expanded={menuOpen} aria-controls="mobile-navigation" onClick={() => setMenuOpen(true)}><Icon name="menu" /></Button>
        </div>
      </div>
      <div className="header-nav"><nav className="container header-nav__inner" aria-label="Основная навигация">
        <NavLink ref={desktopNavigationRef} to="/" end>Главная</NavLink>
        <NavLink to="/pickup">Как получить заказ</NavLink>
      </nav></div>
      <Drawer id="mobile-navigation" title="Меню" open={menuOpen} onOpenChange={setMenuOpen} fallbackFocusRef={desktopNavigationRef}>
          <nav className="mobile-menu__nav" aria-label="Мобильная навигация">
            <NavLink to="/" end onClick={() => setMenuOpen(false)}>Главная <Icon name="arrow" /></NavLink>
            <button type="button" disabled>Каталог</button>
            <NavLink to="/pickup" onClick={() => setMenuOpen(false)}>Как получить заказ <Icon name="arrow" /></NavLink>
            <button type="button" disabled>Профиль</button>
            <button type="button" disabled>Корзина</button>
          </nav>
      </Drawer>
    </header>
  )
}
