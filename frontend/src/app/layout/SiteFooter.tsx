import { Link } from 'react-router'
import { Brand } from './Brand'

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-grid">
        <div><Brand /><p className="footer-description">Маленькие открытия<br />из разных уголков Азии.</p></div>
        <nav className="footer-nav" aria-label="Навигация в подвале"><h2>Покупателям</h2><Link to="/">Главная</Link><Link to="/pickup">Как получить заказ</Link></nav>
      </div>
      <div className="container footer-bottom"><span>© {new Date().getFullYear()} Midori</span></div>
    </footer>
  )
}
