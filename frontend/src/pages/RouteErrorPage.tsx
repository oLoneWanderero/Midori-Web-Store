export function RouteErrorPage() {
  return (
    <main className="container container--narrow message-page" role="alert">
      <p className="eyebrow">MIDORI</p>
      <h1>Не удалось открыть страницу</h1>
      <p className="intro">Попробуйте обновить страницу или вернуться на главную.</p>
      <a className="action-link" href="/">
        На главную
      </a>
    </main>
  )
}
