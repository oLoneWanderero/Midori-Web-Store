import { Link } from 'react-router'

export function Brand() {
  return (
    <Link className="wordmark" to="/" aria-label="Midori — на главную">
      <span className="visually-hidden">Midori</span>
    </Link>
  )
}
