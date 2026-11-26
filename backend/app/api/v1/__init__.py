"""Versioned router for the implemented API endpoints."""

from fastapi import APIRouter

from app.api.v1.account_orders import router as account_orders_router
from app.api.v1.admin import router as admin_router
from app.api.v1.auth import router as auth_router
from app.api.v1.cart import router as cart_router
from app.api.v1.categories import router as categories_router
from app.api.v1.checkout import router as checkout_router
from app.api.v1.health import router as health_router
from app.api.v1.orders import router as orders_router
from app.api.v1.product_reviews import router as product_reviews_router
from app.api.v1.products import router as products_router
from app.api.v1.profile import router as profile_router
from app.api.v1.staff_catalog import router as staff_catalog_router
from app.api.v1.staff_images import router as staff_images_router
from app.api.v1.staff_orders import router as staff_orders_router

router = APIRouter(prefix="/api/v1")
router.include_router(health_router)
router.include_router(auth_router)
router.include_router(profile_router)
router.include_router(account_orders_router)
router.include_router(admin_router)
router.include_router(staff_orders_router)
router.include_router(staff_catalog_router)
router.include_router(staff_images_router)
router.include_router(categories_router)
router.include_router(products_router)
router.include_router(product_reviews_router)
router.include_router(cart_router)
router.include_router(checkout_router)
router.include_router(orders_router)
