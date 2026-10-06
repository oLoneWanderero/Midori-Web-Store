import { Link } from 'react-router'
import { Breadcrumbs } from '../shared/ui'
import './management.css'

export function AdminHomePage() {
  return (
    <div className="container management-page">
      <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: 'Администрирование' }]} />
      <header className="management-heading">
        <div>
          <p className="eyebrow">АДМИНИСТРИРОВАНИЕ</p>
          <h1>Управление магазином</h1>
          <p>Категории каталога, пользователи, системные роли и доступ к аккаунтам.</p>
        </div>
      </header>
      <section className="management-dashboard" aria-label="Разделы администрирования">
        <article>
          <p className="eyebrow">КАТАЛОГ</p>
          <h2>Категории</h2>
          <p>Структура разделов, вложенность и доступность в витрине.</p>
          <Link className="ui-button ui-button--primary" to="/admin/categories">
            Открыть категории
          </Link>
        </article>
        <article>
          <p className="eyebrow">ДОСТУП</p>
          <h2>Пользователи</h2>
          <p>Роли сотрудников и покупателей, блокировка и разблокировка.</p>
          <Link className="ui-button ui-button--primary" to="/admin/users">
            Открыть пользователей
          </Link>
        </article>
      </section>
    </div>
  )
}
