import { Link } from 'react-router'

function RoleLandingPage({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string
  title: string
  description: string
}) {
  return (
    <div className="container container--narrow message-page">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p className="intro">{description}</p>
      <Link className="action-link" to="/">
        На главную
      </Link>
    </div>
  )
}

export function StaffHomePage() {
  return (
    <RoleLandingPage
      eyebrow="СОТРУДНИКАМ"
      title="Рабочий раздел"
      description="Раздел для работы с заказами, ассортиментом и остатками."
    />
  )
}

export function AdminHomePage() {
  return (
    <RoleLandingPage
      eyebrow="АДМИНИСТРИРОВАНИЕ"
      title="Управление магазином"
      description="Раздел для управления пользователями и категориями."
    />
  )
}
