import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { AppProviders } from './app/providers/AppProviders'
import { routes } from './app/router/routes'
import './app/styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Application root is missing')

const router = createBrowserRouter(routes)

createRoot(root).render(
  <StrictMode>
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>,
)
