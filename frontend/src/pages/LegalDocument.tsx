import type { ReactNode } from 'react'
import { Breadcrumbs } from '../shared/ui'
import './legal-document.css'

export function LegalDocument({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="container container--narrow legal-document">
      <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: title }]} />
      <article aria-labelledby="legal-document-title">
        <h1 id="legal-document-title">{title}</h1>
        {children}
      </article>
    </div>
  )
}
