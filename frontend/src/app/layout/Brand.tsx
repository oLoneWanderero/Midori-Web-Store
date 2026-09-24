import { Link } from 'react-router'

export function Brand() {
  return <Link className="wordmark" to="/" aria-label="Midori — на главную">midori<span aria-hidden="true">.</span></Link>
}
