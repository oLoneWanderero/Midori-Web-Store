import { Link } from 'react-router'
import { TopRatedProducts } from '../features/catalog/TopRatedProducts'

export function HomePage() {
  return (
    <div className="container welcome">
      <div className="welcome__body">
        <p className="eyebrow">АЗИАТСКИЕ ТОВАРЫ</p>
        <h1>
          Ближе к Азии.
          <br />
          Маленькие открытия.
        </h1>
        <p className="intro">Знакомые и необычные товары из Азии для повседневной жизни.</p>
        <Link className="action-link" to="/catalog">
          Перейти в каталог
        </Link>
      </div>
      <TopRatedProducts />
    </div>
  )
}
