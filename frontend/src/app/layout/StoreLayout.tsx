import { useEffect, useRef } from 'react'
import { Outlet, useLocation } from 'react-router'
import { CartMergeNotice } from '../../features/auth/CartMergeNotice'
import { SiteHeader } from './SiteHeader'
import { SiteFooter } from './SiteFooter'

export function StoreLayout() {
  const { pathname } = useLocation()
  const previousPath = useRef(pathname)
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (previousPath.current !== pathname) {
      mainRef.current?.focus()
      window.scrollTo(0, 0)
      previousPath.current = pathname
    }
  }, [pathname])

  return (
    <div className="store-layout">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <SiteHeader key={pathname} />
      <CartMergeNotice />
      <main id="main-content" className="store-main" ref={mainRef} tabIndex={-1}>
        <Outlet />
      </main>
      <SiteFooter />
    </div>
  )
}
