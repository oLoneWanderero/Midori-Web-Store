import type { RouteObject } from 'react-router'
import { HomePage } from '../../pages/HomePage'
import { NotFoundPage } from '../../pages/NotFoundPage'
import { RouteErrorPage } from '../../pages/RouteErrorPage'
import { StoreLayout } from '../layout/StoreLayout'
import { PickupPage } from '../../pages/PickupPage'
import { LoadingState } from '../../shared/ui'
import { CatalogPage } from '../../pages/CatalogPage'
import { ProductPage } from '../../pages/ProductPage'
import { CartPage } from '../../pages/CartPage'
import { AccessGate } from '../../features/auth/AccessGate'
import { legalDocuments } from '../../features/legal/documents'

export const routes: RouteObject[] = [
  {
    element: <StoreLayout />,
    errorElement: <RouteErrorPage />,
    hydrateFallbackElement: <LoadingState label="Загружаем страницу…" />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/pickup', element: <PickupPage /> },
      {
        path: legalDocuments.terms.path,
        lazy: async () => ({ Component: (await import('../../pages/TermsPage')).TermsPage }),
      },
      {
        path: legalDocuments.privacy.path,
        lazy: async () => ({
          Component: (await import('../../pages/PrivacyPolicyPage')).PrivacyPolicyPage,
        }),
      },
      { path: '/catalog', element: <CatalogPage /> },
      { path: '/catalog/:categorySlug', element: <CatalogPage /> },
      { path: '/products/:productSlug', element: <ProductPage /> },
      { path: '/cart', element: <CartPage /> },
      {
        path: '/checkout',
        lazy: async () => ({ Component: (await import('../../pages/CheckoutPage')).CheckoutPage }),
      },
      {
        path: '/order/:publicId',
        lazy: async () => ({
          Component: (await import('../../pages/OrderCreatedPage')).OrderCreatedPage,
        }),
      },
      {
        path: '/login',
        lazy: async () => ({ Component: (await import('../../pages/LoginPage')).LoginPage }),
      },
      {
        path: '/register',
        lazy: async () => ({ Component: (await import('../../pages/RegisterPage')).RegisterPage }),
      },
      {
        path: '/verify-email',
        lazy: async () => ({
          Component: (await import('../../pages/VerifyEmailPage')).VerifyEmailPage,
        }),
      },
      {
        path: '/forgot-password',
        lazy: async () => ({
          Component: (await import('../../pages/ForgotPasswordPage')).ForgotPasswordPage,
        }),
      },
      {
        path: '/reset-password',
        lazy: async () => ({
          Component: (await import('../../pages/ResetPasswordPage')).ResetPasswordPage,
        }),
      },
      {
        element: <AccessGate />,
        children: [
          {
            path: '/profile',
            lazy: async () => ({
              Component: (await import('../../pages/ProfilePage')).ProfilePage,
            }),
          },
          {
            path: '/profile/orders',
            lazy: async () => ({
              Component: (await import('../../pages/ProfileOrdersPage')).ProfileOrdersPage,
            }),
          },
          {
            path: '/profile/orders/:orderId',
            lazy: async () => ({
              Component: (await import('../../pages/ProfileOrderPage')).ProfileOrderPage,
            }),
          },
        ],
      },
      {
        element: <AccessGate roles={['STAFF', 'ADMIN']} />,
        children: [
          {
            path: '/staff',
            lazy: async () => ({
              Component: (await import('../../pages/StaffOrdersPage')).StaffOrdersPage,
            }),
          },
          {
            path: '/staff/orders/:orderId',
            lazy: async () => ({
              Component: (await import('../../pages/StaffOrderPage')).StaffOrderPage,
            }),
          },
          {
            path: '/staff/products',
            lazy: async () => ({
              Component: (await import('../../pages/StaffProductsPage')).StaffProductsPage,
            }),
          },
          {
            path: '/staff/products/new',
            lazy: async () => ({
              Component: (await import('../../pages/StaffProductEditorPage'))
                .StaffProductEditorPage,
            }),
          },
          {
            path: '/staff/products/:productId',
            lazy: async () => ({
              Component: (await import('../../pages/StaffProductEditorPage'))
                .StaffProductEditorPage,
            }),
          },
          {
            path: '/staff/inventory',
            lazy: async () => ({
              Component: (await import('../../pages/StaffInventoryPage')).StaffInventoryPage,
            }),
          },
          {
            path: '/staff/inventory/:skuId',
            lazy: async () => ({
              Component: (await import('../../pages/StaffInventoryDetailPage'))
                .StaffInventoryDetailPage,
            }),
          },
          {
            path: '/staff/brands',
            lazy: async () => ({
              Component: (await import('../../pages/StaffBrandsPage')).StaffBrandsPage,
            }),
          },
        ],
      },
      {
        element: <AccessGate roles={['ADMIN']} />,
        children: [
          {
            path: '/admin',
            lazy: async () => ({
              Component: (await import('../../pages/AdminHomePage')).AdminHomePage,
            }),
          },
          {
            path: '/admin/categories',
            lazy: async () => ({
              Component: (await import('../../pages/AdminCategoriesPage')).AdminCategoriesPage,
            }),
          },
          {
            path: '/admin/users',
            lazy: async () => ({
              Component: (await import('../../pages/AdminUsersPage')).AdminUsersPage,
            }),
          },
          {
            path: '/admin/reviews',
            lazy: async () => ({
              Component: (await import('../../pages/AdminReviewsPage')).AdminReviewsPage,
            }),
          },
        ],
      },
      ...(import.meta.env.DEV
        ? [
            {
              path: '/dev/api',
              lazy: async () => ({
                Component: (await import('../../pages/ApiPreviewPage')).ApiPreviewPage,
              }),
            },
            {
              path: '/dev/ui',
              lazy: async () => ({
                Component: (await import('../../pages/UiPreviewPage')).UiPreviewPage,
              }),
            },
          ]
        : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]
