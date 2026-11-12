import { Link } from 'react-router'
import { legalDocuments } from '../../features/legal/documents'

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-grid">
        <nav className="footer-nav" aria-label="Навигация в подвале">
          <h2>Покупателям</h2>
          <Link to="/">Главная</Link>
          <Link to="/catalog">Каталог</Link>
          <Link to="/cart">Корзина</Link>
          <Link to="/pickup">Как получить заказ</Link>
        </nav>
        <nav className="footer-nav" aria-label="Документы магазина">
          <h2>Документы</h2>
          <Link to={legalDocuments.terms.path}>{legalDocuments.terms.title}</Link>
          <Link to={legalDocuments.privacy.path}>{legalDocuments.privacy.title}</Link>
        </nav>
      </div>
      <div className="container footer-bottom">
        <span>© {new Date().getFullYear()} Midori</span>
      </div>
    </footer>
  )
}
