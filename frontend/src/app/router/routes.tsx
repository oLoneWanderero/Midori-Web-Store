import type { RouteObject } from 'react-router'
import { HomePage } from '../../pages/HomePage'
import { NotFoundPage } from '../../pages/NotFoundPage'
import { RouteErrorPage } from '../../pages/RouteErrorPage'
import { StoreLayout } from '../layout/StoreLayout'
import { PickupPage } from '../../pages/PickupPage'
import { LoadingState } from '../../shared/ui'

export const routes: RouteObject[] = [
  {
    element: <StoreLayout />,
    errorElement: <RouteErrorPage />,
    hydrateFallbackElement: <LoadingState label="Загружаем страницу…" />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/pickup', element: <PickupPage /> },
      ...(import.meta.env.DEV ? [{ path: '/dev/ui', lazy: async () => ({ Component: (await import('../../pages/UiPreviewPage')).UiPreviewPage }) }] : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]
